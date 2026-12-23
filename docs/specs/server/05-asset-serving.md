# 7. Asset Serving

## Request Processing

`GET /assets/{hash}` — headers: `accept: */*`, `accept-encoding: br, gzip`

## Architecture: Direct Upload to R2, Public Read Through Worker Edge Cache

Assets are uploaded directly to R2 with presigned URLs, but they are served via `GET /assets/{hash}` from the Worker. The Worker reads from R2, sets immutable caching headers, and populates the Cloudflare edge cache.

```mermaid
flowchart LR
    Publisher --> API["POST /api/assets/upload"]
    API --> R2Write["Presigned single PUT<br/>assets/{hash}"]
    Client --> URL["/assets/{hash}"]
    URL --> Worker["Worker"]
    Worker -->|Cache HIT| Edge["Cloudflare edge cache"]
    Worker -->|Cache MISS| R2Read["Private R2 bucket"]
    R2Read --> Worker
    Worker --> Edge
    Edge --> Client
```

## Upload Contract

1. Client calls `POST /api/assets/upload` with `{ projectId, assets: [{ hash, contentType, contentChecksum, fileExt }] }`, and the server checks each hash (see [Asset Hash](#asset-hash))
2. Server inserts missing asset metadata rows with `byte_size = 0`
3. Server returns `uploaded[]` entries with:
   - `uploadMode: "single"`
   - `uploadUrl`
   - `uploadExpiresAt`
   - `uploadHeaders` including `content-type` and `x-amz-checksum-sha256`
4. Client uploads bytes directly to R2
5. Client calls `POST /api/assets/{hash}/finalize`
6. Server verifies the uploaded object's R2 size, content type, and SHA-256 checksum before setting `byte_size`

## Asset Hash

`contentChecksum` is the base64url SHA-256 of the file. The asset's `hash` is derived from it, so one
file served with two content types is two assets:

```
hash = base64url(SHA-256(contentType + "\0" + lower-case hex of the file's SHA-256))
```

Assets are one table for every organization, so a hash that does not match its content would hand one
publisher's bytes to another. The server therefore refuses, with `400`:

- an asset without `contentChecksum` (`contentChecksum is required. Upgrade the CLI.`);
- an asset whose `hash` does not follow from its `contentType` and `contentChecksum`;
- finalizing a row that was registered before this check and does not satisfy it.

A stored row that does not satisfy the formula is replaced when an upload that does arrives: it goes
back to `byte_size = 0` with the verified content type and checksum, the client gets a new upload URL,
and the server logs an error with the ids of the updates that use the asset.

`fileExt` is not part of the hash. Two publishers may use different extensions for the same bytes, and
the first one registered is kept.

## R2 Object Metadata

When uploading assets to R2, set HTTP metadata and signed checksum headers:

| R2 field         | Value                                |
| ---------------- | ------------------------------------ |
| **Key**          | `assets/{hash}`                      |
| **Content-Type** | MIME type of the asset               |
| **Checksum**     | SHA-256 from `x-amz-checksum-sha256` |

The Worker adds `Cache-Control: public, max-age=31536000, immutable` when serving assets.

## R2 Key Design

Namespace: `assets/{hash}`. The hash is the content address (see [Asset Hash](#asset-hash)). The extension is stored only in the `assets` row.

## Why This Works

Assets are **content-addressed and immutable**:

- Same hash = same content, forever
- Never need to invalidate asset cache (no purge needed)
- `immutable` cache directive = CDN caches for 1 year

This means:

- **No cache purge** needed when publishing (new update = new hashes = new URLs)
- **Worker edge caching** reduces repeated R2 reads after the first miss
- **Client deduplication** — expo-updates only downloads assets not already cached locally

## Compression

- Store assets uncompressed in R2 (original bytes, matching `contentChecksum` for integrity verification)
- Cloudflare can still compress eligible responses at the edge based on the Worker-served `Content-Type`
- The Worker path remains simple: read object, set headers, cache response
