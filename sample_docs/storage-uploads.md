# Uploading files to Supabase Storage

Upload a file with the client library. Pick the bucket with `from()`, then
pass `upload()` the path to store it at and the file itself:

```js
const { data, error } = await supabase.storage
  .from("avatars")
  .upload("user-123/avatar.png", file, { contentType: "image/png" });
```

The bucket has to exist already. The path is the file's full name inside the
bucket, folders included. Check `error` before using `data`: a refused upload
is returned there.

## Replacing a file

Uploading to a path that is already taken fails with "The resource already
exists". Pass `{ upsert: true }` to replace the file instead. A replaced file
can still be served from the CDN cache for a while, so giving each new version
its own path is the safer choice.

## Permissions and size

An upload made with a user's session needs an insert policy on
`storage.objects` for that bucket. Upsert needs select and update policies as
well. Standard uploads suit files up to 6 MB; use resumable uploads for
anything larger.

Source: https://supabase.com/docs/guides/storage/uploads/standard-uploads
