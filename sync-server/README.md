# Writeback sync server (local development)

Run `cargo run` from this directory. The server listens only on `127.0.0.1`; `SYNC_PORT` defaults to `3091` and `SYNC_DB` defaults to `sync-dev.sqlite3`. This is a local development service for synthetic vaults, with no account isolation, authentication, or transport security. Do not expose it or connect real vaults.

For the separate authenticated router and its configuration, see [the v2 contract](V2.md). Never proxy the default preview mode.

## v1 HTTP API

Document IDs and checkpoint names are opaque 1–128 character `[A-Za-z0-9_-]` tokens. Revisions are positive integers, globally increasing, and also serve as change-feed sequence numbers. All document mutations require an exact `expected_head` (compare-and-swap); a stale write returns HTTP 409 with `{"error":"stale_head","current_head":<revision or null>}`. Mutations return HTTP 201 and a change record:

```json
{"document_id":"note_1","revision":1,"kind":"put","source_revision":null,"path":"Notes/Today.md","timestamp":1797897600000}
```

`kind` is `put`, `delete`, or `restore`. `source_revision` is populated only for `restore`. `timestamp` is the server-recorded Unix epoch time in milliseconds of this revision, or null for a legacy revision whose time was never stored. Order by revision, not timestamp. `path` is optional vault-relative display/replication metadata (null if never supplied), not a route token or a server filesystem path. A PUT can update it; omitted or null inherits the previous head's path, as do deletion and restoration. Restoring older bytes does not rename a document. Clients must validate incoming paths against their own filesystem policy before writing.

| Method and route | Request / response |
| --- | --- |
| `GET /health` | `{"status":"ok"}` |
| `PUT /v1/documents/{id}` | `{"expected_head":null,"content_base64":"...","path":"Notes/Today.md"}`. `expected_head` is required; null means never created. Use the tombstone's revision to create fresh bytes after deletion, without first restoring old bytes. `path` is optional. Decoded content limit: 256 KiB. |
| `GET /v1/documents/{id}` | Head (including tombstones) as a change with `content_base64` added; content is null for a tombstone. |
| `GET /v1/documents/{id}/revisions/{revision}` | Specific revision in the same format as a head. |
| `GET /v1/documents/{id}/revisions?after=0&limit=50` | Change records for this document, ascending by revision. Unknown document returns 404. |
| `POST /v1/documents/{id}/delete` | `{"expected_head":1}`. Only a live head can be deleted. |
| `POST /v1/documents/{id}/restore` | `{"expected_head":2,"source_revision":1}`. Only a tombstone can be restored; the source must be a revision of this document with content. |
| `GET /v1/changes?after=0&limit=50` | All change records, ascending by revision. |
| `GET /v1/deleted?after=note_1&limit=50` | Current tombstones only, ascending by document ID. Omit `after` to start at the beginning. |
| `POST /v1/checkpoints` | `{"name":"before_update"}` captures the latest sequence and returns HTTP 201 with `{"name":"before_update","sequence":3}`. Names cannot be overwritten. |
| `GET /v1/checkpoints/{name}` | The checkpoint's `name` and `sequence` (0 if captured before the first change). |
| `GET /v1/checkpoints?after=before_update&limit=50` | Checkpoints ascending by name; omit `after` to start at the beginning. |
| `GET /v1/usage` | `{"live_bytes":123,"history_bytes":456}`. Logical byte counts: current live heads versus all non-head content revisions, including retained content for deleted documents. Does not include database overhead or count tombstones or checkpoints as bytes. |

List responses have `{"items":[...],"next_after":<cursor>,"has_more":false}`. Cursors are exclusive (`after`); absent numeric cursors default to 0 and absent string cursors to null in an empty first page. Default page size is 50, maximum 100. List endpoints do not include content; fetch a specific revision for bytes.

Non-null paths must be relative slash-separated UTF-8 strings of at most 4096 bytes, without backslashes, colons, control characters, empty components, `.` or `..` components.
