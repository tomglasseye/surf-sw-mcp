/**
 * 3 Dec 2026: sea temperature with a wetsuit suggestion, and best hours in the
 * hour before sunrise (or after sunset) named as first or last light, so a
 * 07:00 best hour beside an 08:04 sunrise doesn't read as a bug.
 */

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { buildServer } from "../src/server.js";
import { clearCache } from "../src/upstream.js";
import { todayIn, lightEdge } from "../src/when.js";
import { stubFetch, v2Payload } from "./fixture.js";

const TODAY = todayIn("Europe/London");
const TOMORROW = new Date(Date.parse(`${TODAY}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);

async function connect(body) {
	const server = buildServer({ fetchImpl: stubFetch(body) });
	const client = new Client({ name: "test", version: "0" }, { capabilities: {} });
	const [c, s] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(s), client.connect(c)]);
	return client;
}
const call = async (client, name, args) => {
	const res = await client.callTool({ name, arguments: args });
	return res.content.map((c) => c.text).join("\n");
};

/** A midwinter morning: sunrise 08:04, and the 07:00 hour is the best. */
function winterPayload({ sea = true } = {}) {
	const p = v2Payload({ today: TODAY, tomorrow: TOMORROW });
	for (const day of p.spots[0].forecast.next_5_days) {
		day.sun = { sunrise: "08:04", sunset: "16:17" };
		day.daylight_hours = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
		day.best_hour_by_skill = { beginner: "07:00", intermediate: "07:00", advanced: "12:00" };
		// Make 07:00 the best hour for an intermediate.
		day.hourly[7].surf_score.scoresBySkill.intermediate = 95;
		if (sea) day.summary.seaTemperature = { min: 11.6, max: 12.1, avg: 11.9, wetsuit: "5/4, boots, gloves optional" };
	}
	return p;
}

beforeEach(() => clearCache());

test("lightEdge: the middle of the hour against sunrise and sunset", () => {
	const day = { sun: { sunrise: "08:04", sunset: "16:17" } };
	assert.equal(lightEdge("2026-12-05T07:00", day), "first light, before sunrise");
	assert.equal(lightEdge("07:00", day), "first light, before sunrise");
	assert.equal(lightEdge("08:00", day), null, "08:30 is after an 08:04 sunrise");
	assert.equal(lightEdge("16:00", day), "last light, after sunset");
	assert.equal(lightEdge("15:00", day), null);
	assert.equal(lightEdge("07:00", {}), null, "no sun times, no tag");
});

test("find_surf_spots names a pre-sunrise best hour as first light", async () => {
	const client = await connect(winterPayload());
	const text = await call(client, "find_surf_spots", { latitude: 50.35, longitude: -5.155 });
	assert.match(text, /at 07:00 \(first light, before sunrise\)/);
	assert.match(text, /Scored from an hour before sunrise/);
	assert.doesNotMatch(text, /Hours in the dark are left out/);
});

test("get_spot_forecast tags first light per skill and gives the sea temperature", async () => {
	const client = await connect(winterPayload());
	const text = await call(client, "get_spot_forecast", { spot: "Perranporth" });
	assert.match(text, /intermediate\s+\d+\/100 at 07:00 \(first light, before sunrise\)/);
	assert.match(text, /advanced\s+\d+\/100 at 12:00 —/);
	assert.match(text, /^Sea: 12°C — wetsuit: 5\/4, boots, gloves optional\.$/m);
});

test("a sea range shows both ends; no sea data, no line", async () => {
	const p = winterPayload();
	for (const d of p.spots[0].forecast.next_5_days) d.summary.seaTemperature = { min: 10.6, max: 12.2, avg: 11, wetsuit: "5/4 hooded, boots and gloves" };
	let client = await connect(p);
	let text = await call(client, "find_surf_spots", { latitude: 50.35, longitude: -5.155 });
	assert.match(text, /Sea: 11–12°C — wetsuit: 5\/4 hooded, boots and gloves\./);

	clearCache();
	client = await connect(winterPayload({ sea: false }));
	text = await call(client, "get_spot_forecast", { spot: "Perranporth" });
	assert.doesNotMatch(text, /Sea:/);
});
