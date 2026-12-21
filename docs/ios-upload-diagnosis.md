# iOS Safari Advertisement Upload Diagnosis (I01)

Date: 2026-12-20
Scope: advertisement creation (`POST /api/listings`) and editing
(`PUT /api/listings/:id`) image uploads.

## Environment and limitations

- No physical iPhone/iPad, iOS Safari session, or BrowserStack/device lab is
  available in this environment.
- No running backend/MongoDB or deployed frontend is available; the API base
  and auth path were inspected statically.
- Local request-construction reproduction was executed on Node.js v24.13.0
  against an Express app using the project's actual `config/multer.js` and
  `middleware/error.js` mapping. This reproduces server-side multipart/Multer
  behavior, not iOS Safari's picker or networking stack.
- Dependency behavior was inspected in the installed
  `dealOnItFront-main/node_modules/axios` (Axios 1.15.1).

## Audited files

- Backend: `routes/listings.js`, `config/multer.js`, `middleware/error.js`,
  `controllers/listingController.js`, `middleware/auth.js`, `utils/i18n.js`.
- Frontend: `src/pages/AddListing.jsx`,
  `src/components/Profile/ListingEditModal.jsx`, `src/pages/Profile.jsx`,
  `src/components/Profile/VerificationSection.jsx`,
  `src/services/axios.js`, `src/utils/apiConfig.js`,
  `src/utils/apiError.js`.

## Confirmed findings

### 1. Manual `multipart/form-data` header is set on uploads

- `AddListing.jsx` creates `FormData` and then passes
  `headers: { "Content-Type": "multipart/form-data" }`.
- `Profile.jsx#handleListingUpdate` (used by `ListingEditModal`) does the same.
- `VerificationSection.jsx` already sends `FormData` without setting the
  header, which is the correct pattern.
- Hardcoding `multipart/form-data` without `boundary=...` is unsafe: if the
  HTTP client does not remove/override the header, Multer/busboy cannot parse
  the body.
- Local reproduction sending a hardcoded `Content-Type: multipart/form-data`
  header without a boundary returned HTTP 500 with the generic localized
  `Server error` key.
- **Important nuance:** inspected Axios 1.15.1 browser behavior
  (`lib/helpers/resolveConfig.js`) clears `Content-Type` for `FormData` in
  standard browser environments (`headers.setContentType(undefined)`), so the
  current library version likely masks this defect on modern Safari. It is
  still an incorrect, fragile request (and may differ in other clients,
  adapters, or older versions). Remove the header and let the browser set the
  multipart boundary.

### 2. Listing uploads have no server-side file type validation

- `config/multer.js` uses disk storage with no `fileFilter` and no `limits`.
- Local reproduction confirmed:
  - `notes.txt` (`text/plain`) sent in the `images` field was accepted with
    HTTP 200 and written to `uploads/`.
  - `IMG_0001.HEIC` (`image/heic`) was likewise accepted and saved.
- Frontend is inconsistent: `AddListing.jsx` has no `accept` attribute at all;
  `ListingEditModal.jsx` uses `accept="image/*"` (allows HEIC/HEIF and other
  image formats). iOS camera/library photos are commonly HEIC, while the
  listing UI/other browsers may not render HEIC reliably, and arbitrary
  non-image files can be stored and served publicly.
- Identity verification already has JPEG/PNG MIME + extension + magic-byte
  validation; listing images need an explicit, consistent policy on both
  client and server.

### 3. File-count mismatch produces a misleading error

- `AddListing.jsx` and `ListingEditModal.jsx` allow selecting an unlimited
  number of images; there is no client-side 5-file limit or message.
- `routes/listings.js` limits each upload to 5 files with
  `upload.array("images", 5)`.
- Local reproduction with 6 JPEG files returned HTTP 400
  `{ errorCode: "LIMIT_UNEXPECTED_FILE", key: "errors.unexpectedFile" }`.
- `errors.unexpectedFile` says "Unexpected file field" / Arabic equivalent,
  which does not tell the user that at most 5 photos are allowed. Selecting a
  large group of photos from the iOS library is therefore a confirmed path to
  a confusing failed advertisement submission.

### 4. No image size validation/limit on listing uploads

- `config/multer.js` sets no `fileSize` or `files` limit.
- Client forms do not check file size. Large modern phone photos can reach or
  exceed typical reverse-proxy/body limits and fail with a generic server or
  network error instead of a clear localized message.
- `middleware/error.js` already maps `LIMIT_FILE_SIZE` to
  `errors.fileTooLarge`, but the listing Multer instance never configures a
  size limit and the client has no matching check.

### 5. Error presentation and localization gaps

- `AddListing.jsx` surfaces failures with blocking `alert()` after
  `console.error`; there is no inline accessible error state or field detail.
- Listing uploads call `api.post("/listings", ...)` / `api.put(...)` without a
  `lang` query parameter, so backend localization relies on the browser's
  `Accept-Language` and can disagree with the in-app language selection.
- A malformed multipart request (for example missing boundary) reaches the
  generic error handler and returns localized `"Server error"`, which does not
  explain the upload problem.
- `getApiErrorMessage` can read `{ message }`, `{ error }`, or `{ errors }`,
  so structured backend JSON errors are displayable; the issue is missing
  validation/allowed-format details and presentation, not total error loss.

### 6. Storage/filename observations

- `config/multer.js` stores files under `uploads/` with a timestamp/random
  suffix plus `path.extname(file.originalname)` (case preserved, potentially
  empty if the client filename has no extension).
- Files are written by Multer before route validation runs; validation
  failures can leave unreferenced files on disk. Not an iOS-only failure, but
  should be addressed while hardening uploads in I02.

## Checked and not found to be the cause

- **Shared API base URL:** `src/services/axios.js` uses
  `getApiBaseUrl()`; `api.post("/listings", ...)` resolves to the configured
  `/api/listings` without duplicate `/api`. No base-URL defect found.
- **Auth header:** the Axios request interceptor adds
  `Authorization: Bearer <localStorage.token>`; `/api/listings` POST/PUT are
  protected by `protect`. No iOS-specific auth-header defect found; missing or
  expired tokens correctly return 401/403 rather than being an upload bug.
- **FormData field names:** `AddListing`/`Profile` append `images` matching
  `upload.array("images", 5)`, and required text fields are included. No field
  name mismatch found.
- **Body size parser:** global `express.json()` does not consume
  `multipart/form-data`; Multer handles the multipart body. Not the cause.

## Unverified device-specific risks

These cannot be confirmed or ruled out without real iOS Safari testing:

- iOS photo-picker transcoding/HEIC behavior when using Camera vs Photo
  Library vs Files, and whether the selected file's MIME type/extension varies
  by iOS version.
- Mobile Safari networking timeouts/cancellations for large uploads on slow
  connections.
- Visual/touch behavior of the transparent overlaid file input in
  `AddListing.jsx` versus the label-wrapped hidden input in
  `ListingEditModal.jsx`.
- iOS Safari memory pressure with many full-resolution photos.

No speculative iOS-only workaround should be added. I02 should fix the
confirmed defects above and record real-iOS verification status honestly.

## Local reproduction summary

| Case | Result |
| --- | --- |
| 1 JPEG in `images` field + `title` | HTTP 200; saved as `<timestamp>-<random>.jpg` |
| `notes.txt` (`text/plain`) in `images` field | HTTP 200; saved to public `uploads/` (no type validation) |
| `IMG_0001.HEIC` (`image/heic`) in `images` field | HTTP 200; saved to public `uploads/` |
| 6 JPEGs in `images` field | HTTP 400 `LIMIT_UNEXPECTED_FILE` mapped to `errors.unexpectedFile` |
| Hardcoded `Content-Type: multipart/form-data` with no boundary | HTTP 500 generic `Server error` |

Temporary reproduction files were removed from `uploads/` after the check.

## I02 fix targets

1. Remove manual `Content-Type: multipart/form-data` headers from all listing
   upload calls; send `FormData` and let Axios/browser set the boundary; pass
   `lang` for localized errors.
2. Add a shared listing image validation policy (allowed JPEG/PNG types,
   extension + magic bytes server-side, max 5 files, sensible per-file size
   limit) with matching client validation before upload.
3. Validate files in Multer memory storage before writing to `uploads/`, with
   safe generated filenames and no unreferenced writes on validation failure.
4. Map Multer/validation failures to clear localized Arabic/English messages
   (including exceeding the 5-image limit and file size/type) and display them
   inline/accessibly in the add/edit pages.
5. Add backend unit/API multipart tests and frontend utility tests; run build
   and lint. Document real iOS Safari verification as not performed unless an
   actual device is available.
