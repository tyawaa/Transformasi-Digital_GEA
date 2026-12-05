import assert from "node:assert/strict";
import { test } from "node:test";
import { stepGeofence } from "../src/domain/geofence.ts";
import { createLocationFeed, LocationFeedError, LOCATION_MAX_AGE_MS, LOCATION_WAIT_MS } from "../src/services/locationFeed.ts";
import checkpoints from "../../backend/data/checkpoints.json" with { type: "json" };

test("peta dan verifikasi memakai posisi segar yang sama; semua pusat POI lolos radius 1,5 m", async () => {
  const feed = createLocationFeed();
  for (const poi of checkpoints.pois) {
    const fix = { latitude: poi.latitude, longitude: poi.longitude, accuracyMeters: 5 };
    feed.publish({ fix, timestampMs: Date.now(), source: "device" });
    const received = await feed.read(new AbortController().signal);
    assert.equal(received, feed.current());
    assert.deepEqual(stepGeofence([], received, [{ ...poi, id: poi.idPoi }]).inside, [poi.idPoi]);
    assert.equal(poi.radiusMeters, 1.5);
    const outside = { ...fix, latitude: fix.latitude + 2 / 111_195 };
    assert.deepEqual(stepGeofence([], outside, [{ ...poi, id: poi.idPoi }]).inside, []);
  }
});

test("posisi lama tidak dipakai; pemeriksaan menunggu pembaruan aliran yang sama", async () => {
  const feed = createLocationFeed();
  const oldFix = { latitude: 0, longitude: 0, accuracyMeters: 5 };
  const freshFix = { latitude: -6.900722, longitude: 107.621361, accuracyMeters: 5 };
  feed.publish({ fix: oldFix, timestampMs: Date.now() - LOCATION_MAX_AGE_MS - 1, source: "device" });
  assert.equal(feed.current(), null);
  const first = feed.read(new AbortController().signal);
  const second = feed.read(new AbortController().signal);
  feed.publish({ fix: freshFix, timestampMs: Date.now(), source: "device" });
  assert.deepEqual(await Promise.all([first, second]), [freshFix, freshFix]);
});

test("timeout, error penyedia dan pembatalan menyelesaikan pemeriksaan tanpa loading abadi", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const feed = createLocationFeed();
  const timeout = assert.rejects(feed.read(new AbortController().signal), { code: "LOCATION_TIMEOUT" });
  context.mock.timers.tick(LOCATION_WAIT_MS);
  await timeout;
  const provider = assert.rejects(feed.read(new AbortController().signal), { code: "LOCATION_PERMISSION_DENIED" });
  feed.fail(new LocationFeedError("LOCATION_PERMISSION_DENIED", "Permission denied"));
  await provider;
  feed.restart();
  const controller = new AbortController();
  const cancelled = assert.rejects(feed.read(controller.signal), { name: "AbortError" });
  controller.abort();
  await cancelled;
  const stopped = assert.rejects(feed.read(new AbortController().signal), { code: "LOCATION_STOPPED" });
  feed.reset();
  await stopped;
});

test("simulasi eksplisit tetap tersedia, GPS lemah tidak lolos, kegagalan menghapus posisi lama", async () => {
  const feed = createLocationFeed();
  const fix = { latitude: -6.900722, longitude: 107.621361, accuracyMeters: 35 };
  feed.publish({ fix, timestampMs: 0, source: "simulation" });
  assert.equal(await feed.read(new AbortController().signal), fix);
  assert.equal(stepGeofence([], fix, []).weak, true);
  feed.fail(new LocationFeedError("LOCATION_UNAVAILABLE", "Provider unavailable"));
  assert.equal(feed.current(), null);
  await assert.rejects(feed.read(new AbortController().signal), { code: "LOCATION_UNAVAILABLE" });
});
