"""
Re-running the ingest must leave unchanged documents alone: past eval results
point at their chunk ids. The database is a small in-memory stand-in.
Run with: pytest tests/
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

import db_client  # noqa: E402
import ingest  # noqa: E402

URL = "local://doc.md"
TEXT = "First paragraph.\n\n" + "x" * 790


class FakeTable:
    def __init__(self, db, name):
        self.db, self.name, self.op, self.where, self.new = db, name, "select", [], []

    def select(self, _columns):
        return self

    def delete(self):
        self.op = "delete"
        return self

    def insert(self, rows):
        self.op, self.new = "insert", rows if isinstance(rows, list) else [rows]
        return self

    def eq(self, column, value):
        self.where.append((column, value))
        return self

    def execute(self):
        rows = self.db.rows[self.name]
        if self.op == "insert":
            found = [{"id": self.db.next_id(), **row} for row in self.new]
            rows.extend(found)
        else:
            found = [r for r in rows if all(r[c] == v for c, v in self.where)]
        if self.op == "delete":
            gone = {r["id"] for r in found}
            self.db.rows[self.name] = [r for r in rows if r["id"] not in gone]
            chunks = self.db.rows["document_chunks"]
            self.db.rows["document_chunks"] = [c for c in chunks if c["document_id"] not in gone]
        return type("Response", (), {"data": found})


class FakeDb:
    def __init__(self):
        self.rows, self.last = {"documents": [], "document_chunks": []}, 0

    def next_id(self):
        self.last += 1
        return self.last

    def table(self, name):
        return FakeTable(self, name)

    def chunk_ids(self):
        return [c["id"] for c in self.rows["document_chunks"]]


@pytest.fixture
def db(monkeypatch):
    fake = FakeDb()
    monkeypatch.setattr(db_client, "get_supabase_client", lambda: fake)
    monkeypatch.setattr(ingest, "embed_texts", lambda texts: [[0.0] for _ in texts])
    ingest.ingest_document(URL, "Doc", TEXT)
    assert len(fake.chunk_ids()) == 2
    return fake


def test_unchanged_document_keeps_its_chunks(db, capsys):
    before = db.chunk_ids()
    ingest.ingest_document(URL, "Doc", TEXT)
    assert db.chunk_ids() == before
    assert "unchanged: Doc" in capsys.readouterr().out


def test_changed_document_is_replaced(db):
    before = db.chunk_ids()
    ingest.ingest_document(URL, "Doc", "New text.")
    assert len(db.rows["documents"]) == 1
    assert [c["content"] for c in db.rows["document_chunks"]] == ["New text."]
    assert not set(before) & set(db.chunk_ids())


def test_document_missing_a_chunk_is_reloaded(db):
    db.rows["document_chunks"].pop()
    ingest.ingest_document(URL, "Doc", TEXT)
    assert len(db.chunk_ids()) == 2


def test_document_split_differently_is_reloaded(db):
    db.rows["document_chunks"][0]["content"] = "An older split."
    ingest.ingest_document(URL, "Doc", TEXT)
    assert "An older split." not in [c["content"] for c in db.rows["document_chunks"]]


def test_failed_embedding_keeps_the_old_version(db, monkeypatch):
    def fail(_texts):
        raise ConnectionError("embedding provider down")

    before = db.chunk_ids()
    monkeypatch.setattr(ingest, "embed_texts", fail)
    with pytest.raises(ConnectionError):
        ingest.ingest_document(URL, "Doc", "New text.")
    assert db.chunk_ids() == before


def test_force_reloads_an_unchanged_document(db):
    before = db.chunk_ids()
    ingest.ingest_document(URL, "Doc", TEXT, force=True)
    assert len(db.chunk_ids()) == 2
    assert not set(before) & set(db.chunk_ids())
