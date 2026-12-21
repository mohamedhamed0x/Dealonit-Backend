const test = require("node:test");
const assert = require("node:assert/strict");
const {
  MAX_DETAILED_ADDRESS_LENGTH,
  evaluateLocationDetails,
} = require("../utils/locationDetails");

test("location details are optional and valid when everything is omitted", () => {
  const result = evaluateLocationDetails({});
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.values, {
    detailedAddress: undefined,
    coordinates: undefined,
  });
});

test("detailed address is trimmed, blank is ignored, and length is bounded", () => {
  const trimmed = evaluateLocationDetails({
    detailedAddress: "  Al Olaya, Tahlia St  ",
  });
  assert.equal(trimmed.valid, true);
  assert.equal(trimmed.values.detailedAddress, "Al Olaya, Tahlia St");

  const blank = evaluateLocationDetails({ detailedAddress: "   " });
  assert.equal(blank.valid, true);
  assert.equal(blank.values.detailedAddress, undefined);

  const tooLong = evaluateLocationDetails({
    detailedAddress: "x".repeat(MAX_DETAILED_ADDRESS_LENGTH + 1),
  });
  assert.equal(tooLong.valid, false);
  assert.deepEqual(tooLong.errors, [
    { param: "detailedAddress", key: "validation.addressTooLong" },
  ]);

  const exact = evaluateLocationDetails({
    detailedAddress: "x".repeat(MAX_DETAILED_ADDRESS_LENGTH),
  });
  assert.equal(exact.valid, true);
});

test("nested coordinates accept objects and JSON strings within range", () => {
  const nested = evaluateLocationDetails({
    coordinates: { lat: 24.7136, lng: 46.6753 },
  });
  assert.equal(nested.valid, true);
  assert.deepEqual(nested.values.coordinates, { lat: 24.7136, lng: 46.6753 });

  const asStrings = evaluateLocationDetails({
    coordinates: { lat: "24.7136", lng: "46.6753" },
  });
  assert.equal(asStrings.valid, true);
  assert.deepEqual(asStrings.values.coordinates, {
    lat: 24.7136,
    lng: 46.6753,
  });

  const json = evaluateLocationDetails({
    coordinates: '{"lat":21.4858,"lng":39.1925}',
  });
  assert.equal(json.valid, true);
  assert.deepEqual(json.values.coordinates, { lat: 21.4858, lng: 39.1925 });
});

test("top-level lat/lng fields are supported and zero coordinates are valid", () => {
  const topLevel = evaluateLocationDetails({ lat: "26.4207", lng: "50.0888" });
  assert.equal(topLevel.valid, true);
  assert.deepEqual(topLevel.values.coordinates, {
    lat: 26.4207,
    lng: 50.0888,
  });

  const zero = evaluateLocationDetails({ lat: 0, lng: 0 });
  assert.equal(zero.valid, true);
  assert.deepEqual(zero.values.coordinates, { lat: 0, lng: 0 });
});

test("coordinates require both lat and lng together", () => {
  const onlyLat = evaluateLocationDetails({ lat: 24.7 });
  assert.equal(onlyLat.valid, false);
  assert.deepEqual(onlyLat.errors, [
    { param: "coordinates", key: "validation.coordinatesBothRequired" },
  ]);
  assert.equal(onlyLat.values.coordinates, undefined);

  const onlyLng = evaluateLocationDetails({ coordinates: { lng: 46.6 } });
  assert.equal(onlyLng.valid, false);
  assert.equal(onlyLng.errors[0].key, "validation.coordinatesBothRequired");
});

test("coordinates outside valid latitude/longitude ranges are rejected", () => {
  const badLat = evaluateLocationDetails({ lat: 91, lng: 46.6 });
  assert.equal(badLat.valid, false);
  assert.deepEqual(badLat.errors, [
    { param: "lat", key: "validation.latitude" },
  ]);

  const badLng = evaluateLocationDetails({ lat: 24.7, lng: -181 });
  assert.equal(badLng.valid, false);
  assert.deepEqual(badLng.errors, [
    { param: "lng", key: "validation.longitude" },
  ]);

  const both = evaluateLocationDetails({ lat: "abc", lng: 200 });
  assert.equal(both.valid, false);
  assert.deepEqual(
    both.errors.map((error) => error.param),
    ["lat", "lng"],
  );

  const boundaries = evaluateLocationDetails({ lat: -90, lng: 180 });
  assert.equal(boundaries.valid, true);
  assert.deepEqual(boundaries.values.coordinates, { lat: -90, lng: 180 });
});

test("malformed coordinates values are rejected explicitly", () => {
  const invalidJson = evaluateLocationDetails({ coordinates: "{broken" });
  assert.equal(invalidJson.valid, false);
  assert.deepEqual(invalidJson.errors, [
    { param: "coordinates", key: "validation.coordinatesInvalid" },
  ]);

  const arrayValue = evaluateLocationDetails({ coordinates: [24, 46] });
  assert.equal(arrayValue.valid, false);
  assert.equal(arrayValue.errors[0].key, "validation.coordinatesInvalid");

  const scalar = evaluateLocationDetails({ coordinates: 42 });
  assert.equal(scalar.valid, false);
  assert.equal(scalar.errors[0].key, "validation.coordinatesInvalid");

  const emptyString = evaluateLocationDetails({ coordinates: "  " });
  assert.equal(emptyString.valid, true);
  assert.equal(emptyString.values.coordinates, undefined);
});

test("detailed address and coordinates validate together independently", () => {
  const result = evaluateLocationDetails({
    detailedAddress: "King Fahd Road",
    coordinates: { lat: 120, lng: 46.6 },
  });
  assert.equal(result.valid, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].key, "validation.latitude");
  assert.equal(result.values.detailedAddress, "King Fahd Road");
  assert.equal(result.values.coordinates, undefined);
});
