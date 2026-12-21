const MAX_DETAILED_ADDRESS_LENGTH = 300;

const hasValue = (value) =>
  value !== undefined && value !== null && String(value).trim() !== "";

/**
 * Validate optional detailed address and optional browser-geolocation
 * coordinates. Coordinates must be supplied as a lat/lng pair with valid
 * ranges. Coordinates may be nested (`coordinates: { lat, lng }` or a JSON
 * string of that object) or supplied as top-level `lat`/`lng` fields (used by
 * multipart forms).
 */
const evaluateLocationDetails = ({
  detailedAddress,
  coordinates,
  lat,
  lng,
} = {}) => {
  const errors = [];
  const values = { detailedAddress: undefined, coordinates: undefined };

  if (detailedAddress !== undefined && detailedAddress !== null) {
    const cleaned = String(detailedAddress).trim();
    if (cleaned.length > MAX_DETAILED_ADDRESS_LENGTH) {
      errors.push({
        param: "detailedAddress",
        key: "validation.addressTooLong",
      });
    } else if (cleaned) {
      values.detailedAddress = cleaned;
    }
  }

  let nested = {};
  let coordinatesMalformed = false;
  if (typeof coordinates === "string") {
    const trimmed = coordinates.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          nested = parsed;
        } else {
          coordinatesMalformed = true;
        }
      } catch {
        coordinatesMalformed = true;
      }
    }
  } else if (coordinates && typeof coordinates === "object") {
    if (Array.isArray(coordinates)) {
      coordinatesMalformed = true;
    } else {
      nested = coordinates;
    }
  } else if (coordinates !== undefined && coordinates !== null) {
    coordinatesMalformed = true;
  }

  if (coordinatesMalformed) {
    errors.push({ param: "coordinates", key: "validation.coordinatesInvalid" });
    return { valid: false, errors, values };
  }

  const rawLat =
    hasValue(nested.lat) || nested.lat === 0 ? nested.lat : lat;
  const rawLng =
    hasValue(nested.lng) || nested.lng === 0 ? nested.lng : lng;
  const hasLat = hasValue(rawLat);
  const hasLng = hasValue(rawLng);

  if (hasLat !== hasLng) {
    errors.push({
      param: "coordinates",
      key: "validation.coordinatesBothRequired",
    });
  } else if (hasLat && hasLng) {
    const latNumber = Number(rawLat);
    const lngNumber = Number(rawLng);
    const latValid =
      Number.isFinite(latNumber) && latNumber >= -90 && latNumber <= 90;
    const lngValid =
      Number.isFinite(lngNumber) && lngNumber >= -180 && lngNumber <= 180;

    if (!latValid) {
      errors.push({ param: "lat", key: "validation.latitude" });
    }
    if (!lngValid) {
      errors.push({ param: "lng", key: "validation.longitude" });
    }
    if (latValid && lngValid) {
      values.coordinates = { lat: latNumber, lng: lngNumber };
    }
  }

  return { valid: errors.length === 0, errors, values };
};

module.exports = {
  MAX_DETAILED_ADDRESS_LENGTH,
  evaluateLocationDetails,
};
