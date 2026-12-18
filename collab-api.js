// Collab: browser client for the Circles backend (pairs with schema.sql).
// Load it from the page with:  <script type="module"> import * as api from "./collab-api.js"; ... </script>
//
// Fill in the two values below from your Supabase project's API settings.
// The publishable key is meant to ship in the page; the access rules in
// schema.sql are what protect the data. Never put a secret key here.

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const SUPABASE_URL = "https://aqwmqhrtqpznnxfuvpbf.supabase.co";
const SUPABASE_KEY = "sb_publishable_dZQoQUKQuq48n09Q2yR8WQ_gi_VYK1U";

// The page checks this and falls back to code swapping until both values are filled in.
export const configured = !SUPABASE_URL.includes("YOUR-PROJECT") && !SUPABASE_KEY.endsWith("...");

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// Same launch date as EPOCH in the page and private.today() in schema.sql.
const EPOCH = Date.UTC(2026, 11, 17);
export function dayNumber(now = new Date()) {
  return Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - EPOCH) / 864e5);
}

function check({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

// ---------------------------------------------------------------- who you are

// Returns the signed-in user, creating a device-bound account on first use.
// The account lives in this browser: clearing site data or switching device
// loses it until you add email or Apple/Google sign-in for recovery.
export async function signIn() {
  const { data: { session } } = await supabase.auth.getSession();
  if (session) return session.user;
  return check(await supabase.auth.signInAnonymously()).user;
}

// Your player row, or null if you have not set a name yet.
export async function me() {
  const user = await signIn();
  return check(await supabase.from("players").select("id, name").eq("id", user.id).maybeSingle());
}

// Set or change your display name (1 to 14 characters).
export async function saveName(name) {
  const user = await signIn();
  return check(await supabase.from("players").upsert({ id: user.id, name: name.trim() }).select("id, name").single());
}

// ---------------------------------------------------------------- circles

// Creates a circle and puts you in it. The result includes invite_code.
export async function createCircle(name) {
  await signIn();
  return check(await supabase.rpc("create_circle", { circle_name: name }));
}

// The link to send to someone you want in the circle.
export function inviteLink(circle) {
  const url = new URL(location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set("join", circle.invite_code);
  return url.toString();
}

// The invite code in the current address, if the page was opened from an invite link.
export function pendingInvite() {
  return new URLSearchParams(location.search).get("join");
}

// Joins the circle named in the address and tidies the address afterwards.
// Returns the circle id, or null if there was no invite in the address.
// Throws "Set your name first" if the player has no name yet: ask for one,
// call saveName(), then call this again.
export async function joinFromLink() {
  const code = pendingInvite();
  if (!code) return null;
  await signIn();
  const circleId = check(await supabase.rpc("join_circle", { code }));
  history.replaceState(null, "", location.pathname);
  return circleId;
}

// Every circle you are in, with its members' names.
export async function myCircles() {
  await signIn();
  const rows = check(await supabase
    .from("circles")
    .select("id, name, invite_code, memberships(player_id, joined_at, players(name))")
    .order("created_at"));
  return rows.map((c) => ({
    id: c.id,
    name: c.name,
    invite_code: c.invite_code,
    members: c.memberships
      .sort((a, b) => a.joined_at.localeCompare(b.joined_at))
      .map((m) => ({ id: m.player_id, name: m.players?.name ?? "Someone" })),
  }));
}

export async function leaveCircle(circleId) {
  const user = await signIn();
  check(await supabase.from("memberships").delete().eq("circle_id", circleId).eq("player_id", user.id));
}

// ---------------------------------------------------------------- playing

// Call when the round begins. Returns the server's start time; run the clock
// from this, not from the device, so a reload cannot buy more time.
export async function startPlay(game, day = dayNumber()) {
  await signIn();
  return new Date(check(await supabase.rpc("start_play", { g: game, d: day })));
}

// Call when the round ends. Returns true if the server judged it late.
//   wheel: submitPlay("wheel", day, { words: ["fire", "work"] })
//   brain: submitPlay("brain", day, { answers: ["cheese", "spoon", "7", "lion", "keys"], call: 3 })
export async function submitPlay(game, day, result) {
  return check(await supabase.rpc("submit_play", { g: game, d: day, r: result }));
}

// Your own play for a day (null if you have not started).
export async function myPlay(game, day = dayNumber()) {
  const user = await signIn();
  return check(await supabase.from("plays").select("started_at, submitted_at, late, result")
    .eq("player_id", user.id).eq("game", game).eq("day", day).maybeSingle());
}

// ---------------------------------------------------------------- reveals

// Who in a circle has played today, without their results. Safe to show before
// you have played: [{ player_id, name, game, played }]
export async function circleStatus(circleId, day = dayNumber()) {
  return check(await supabase.rpc("circle_status", { c: circleId, d: day }));
}

// The results for one circle, one game, one day. Only returns other people's
// results once you have played yourself; before that you get at most your own.
// A reveal is ready when this has two or more entries.
export async function circleReveal(circleId, game, day = dayNumber()) {
  const members = check(await supabase.from("memberships")
    .select("player_id, players(name)").eq("circle_id", circleId));
  const names = new Map(members.map((m) => [m.player_id, m.players?.name ?? "Someone"]));
  const plays = check(await supabase.from("plays")
    .select("player_id, result, late, submitted_at")
    .eq("game", game).eq("day", day)
    .not("submitted_at", "is", null)
    .in("player_id", [...names.keys()]));
  return plays.map((p) => ({ id: p.player_id, name: names.get(p.player_id), late: p.late, result: p.result }));
}

// ---------------------------------------------------------------- the invite flow, end to end
//
//   const code = api.pendingInvite();          // opened from an invite link?
//   let player = await api.me();
//   if (!player) player = await api.saveName(askForName());
//   if (code) await api.joinFromLink();
//   const circles = await api.myCircles();     // home screen: one row per circle
//   const status = await api.circleStatus(circles[0].id);
//
//   const startedAt = await api.startPlay("wheel");
//   ...two minutes later...
//   await api.submitPlay("wheel", api.dayNumber(), { words: found });
//   const reveal = await api.circleReveal(circles[0].id, "wheel");
//   if (reveal.length >= 2) showReveal(reveal);
