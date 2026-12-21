# iOS Listing Upload Fix and Verification (I02)

Date: 2026-12-20
Follow-up to `docs/ios-upload-diagnosis.md` (I01).

## Fixes applied

1. **Removed manual multipart `Content-Type` headers**
   - `dealOnItFront-main/src/pages/AddListing.jsx` and
     `dealOnItFront-main/src/pages/Profile.jsx` now pass `FormData` to Axios
     without overriding `Content-Type`, so the browser sets
     `multipart/form-data; boundary=...`.
   - Both upload requests pass `params: { lang: language }` so backend
     validation/Multer errors use the selected in-app language.
   - `VerificationSection.jsx` already used this correct pattern and was not
     changed.

2. **Server-side listing image validation and safe storage**
   - New `dealOnIt-main/utils/listingImage.js`:
     - Allows JPEG/PNG only (`image/jpeg`, `image/png`).
     - Requires matching extension (`.jpg`, `.jpeg`, `.png`), declared MIME
       type, and real magic bytes (`FF D8 FF` for JPEG / PNG signature).
     - Enforces maximum 5 images and 5 MB per image.
     - Generates random server-controlled filenames (`<32 hex>.<jpg|png>`)
       instead of trusting client names or extensions.
     - Exposes `validateListingImages`, `saveListingImages`, and
       `deleteListingImages`.
   - `dealOnIt-main/config/multer.js` now uses Multer memory storage with
     limits (`files: 5`, `fileSize: 5 MB`, `fields: 30`) and a MIME +
     extension `fileFilter`. Files are never written to public `uploads/`
     until magic-byte validation succeeds.
   - `dealOnIt-main/controllers/listingController.js` validates all files
     before writing, saves generated filenames only after request/field
     validation, and removes newly written files if listing creation/save
     fails. Invalid multipart requests leave no orphaned files.
   - `dealOnIt-main/routes/listings.js` uses the hardened upload middleware
     for both `POST /api/listings` and `PUT /api/listings/:id`.

3. **Localized, actionable Multer/upload errors**
   - `dealOnIt-main/middleware/error.js` maps:
     - `INVALID_LISTING_IMAGE` -> HTTP 400 `errors.listingImageType`
     - `LIMIT_LISTING_IMAGES` -> HTTP 400 `errors.tooManyImages`
     - `LIMIT_FILE_SIZE` -> HTTP 413 `errors.fileTooLarge` (message now states
       the 5 MB maximum)
     - malformed multipart (`Boundary not found`, unknown Multer error) ->
       HTTP 400 `errors.invalidMultipart`
   - Added Arabic/English messages in `dealOnIt-main/utils/i18n.js` including
     `errors.listingImageType`, `errors.listingImageSize`,
     `errors.listingImageInvalid`, `errors.tooManyImages`, and
     `errors.invalidMultipart`. Also handles genuine-image validation errors
     from the controller with param `images`.

4. **Client-side validation and accessible error display**
   - New `dealOnItFront-main/src/utils/listingImages.js` mirrors the backend
     policy (max 5 images, JPEG/PNG MIME + extension, 5 MB each).
   - `AddListing.jsx` and `ListingEditModal.jsx` set
     `accept="image/jpeg,image/png"`, validate selections before upload, reset
     invalid selections, and show localized errors inline with `role="alert"`
     (plus image hint and submit status/error messages instead of blocking
     `alert()` calls).
   - `Profile.jsx` displays edit submission errors inside the edit modal
     (`editError` prop) and keeps the modal open on failure.
   - Added translation keys in `dealOnItFront-main/src/context/LanguageContext.jsx`:
     `listingImagesHint`, `listingImagesLimitError`,
     `listingImagesTypeError`, `listingImagesSizeError`.

## Automated verification executed

- Backend: `npm test` from `dealOnIt-main/` -> **227/227 passing**.
  - New `tests/listingImage.test.js` (5 tests): MIME/extension matching,
    magic-byte/empty/size validation, max-count/error-key mapping, safe
    filename generation, disk write/cleanup.
  - New `tests/listingUploadRoutes.test.js` (7 tests): real HTTP multipart
    requests through Express + `routes/listings` + actual Multer/error
    middleware verify valid JPEG/PNG acceptance with generated filenames,
    rejection of non-image/HEIC, spoofed JPEG content, sixth image, oversized
    file, malformed multipart boundary, Arabic localization, no files written
    on validation/create failure, and PUT replace/reject behavior.
  - Updated `tests/errorMiddleware.test.js` for new mappings.
- Frontend: `npm test` from `dealOnItFront-main/` -> **51/51 passing**
  (new `src/utils/listingImages.test.js` has 4 tests).
- Frontend: `npm run build` succeeds (chunk-size warning only).
- Targeted ESLint:
  - `src/utils/listingImages.js`, `src/utils/listingImages.test.js`,
    `src/pages/AddListing.jsx`, `src/components/Profile/ListingEditModal.jsx`
    pass with no reported issues.
  - `src/pages/Profile.jsx` reports only the pre-existing
    `react-hooks/set-state-in-effect` error at line 114 (`setProfileData` in
    the existing profile sync effect); unchanged by I02.
  - `src/context/LanguageContext.jsx` reports only pre-existing baseline
    duplicate `termsOfUse`/`privacyPolicy` keys and fast-refresh export
    warning; unchanged by I02.
- `uploads/` was checked empty after backend tests (tests clean up generated
  files).

## Real-device / browser verification status

**BLOCKED — not performed.** No physical iPhone/iPad, iOS Safari session,
Android device, desktop browser session, deployed frontend/backend, or
MongoDB instance is available in this environment. Therefore:

- The actual iOS Safari photo picker/HEIC transcoding behavior was not
  exercised on a real device.
- Desktop Chrome/Firefox/Safari and Android Chrome upload flows were not
  manually exercised in a browser; automated tests exercise the same backend
  multipart/validation paths using standard `FormData` requests.
- HEIC files are explicitly rejected by client and server policy with a clear,
  localized message (JPG/PNG only). If a future iOS picker returns HEIC instead
  of transcoding to JPEG, the user receives an actionable error instead of a
  generic failure; supporting HEIC storage would be a separate policy change
  requiring image handling/security review.

To complete real-device verification once available: deploy/run backend +
frontend over HTTPS, log in on iOS Safari, open Add Listing, select 1–5 photos
from Library/Camera/Files, submit, then verify listing appears with images;
also repeat with >5 photos, a non-image file, a spoofed image extension, and
edit-listing uploads, confirming localized inline errors and no orphaned
files in `uploads/`. Record actual device/iOS version results here before
claiming real iOS readiness.
