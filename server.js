// Meridian Team platform — single Node server (built-ins + sharp only).
// Owner dashboard controls all agents; each agent has a card (/a/:slug) + dashboard (/a/:slug/admin).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { db, save } from "./lib/store.js";
import {
  normalizeProfile, normalizeSettings, normalizeAppearance, resolveCardColors, DEFAULT_APPEARANCE, FIELDS, DEFAULT_MESSAGE, cleanFields, displayTitle,
  hashPass, checkPass, makeSessionCookie, clearCookie, readSession, describeDevice, encField, decField,
  DEFAULT_PRODUCTS, DEFAULT_PROMISES, parseCookies,
} from "./lib/core.js";
import { STATE_NAMES, statesFor } from "./lib/states.js";
import {
  ensureDeveloper, getDeveloper, setDeveloperPass, setDevAlerts, setDevCompliance, platformBrand,
  listAgencies, getAgency, getAgencyBySlug, getAgencyByOwnerEmail, createAgency, updateAgency, deleteAgency, setOwnerPass, agencySummary,
  agencyLicensed, licenseDaysLeft, setAgencyLicense, setAgencyStripe, getAgencyByStripeCustomer,
  agentLocked, agentLoginFail, agentLoginOk, ownerLocked, ownerLoginFail, ownerLoginOk,
  agentDenied, denyAgent, reinstateAgent, requestReinstate,
  isPlatformFrozen, setPlatformFrozen,
  childAgencies, agencyScopeIds,
  listAgents, getAgent, getAgentBySlug, getAgentByEmail, createAgent, updateAgent, deleteAgent, agentSummary, agencyOf, effectivePlan,
  getCardBySlug, getCardsForAgent, createCard, deleteCard, MAX_EXTRA_CARDS,
  listAccountRequests, addAccountRequest, setAccountRequestStatus,
} from "./lib/model.js";
import { cardPNG } from "./lib/og.js";
import { alertNewLead, sendEmail, welcomeEmailHTML, emailStatus, sendTestEmail, emailHealth, sendCardShare } from "./lib/notify.js";
import { vapidPublicKey, addSubscription, pushToAgent } from "./lib/push.js";
import { addNativeToken, pushNativeToAgent, pushNativeDiag } from "./lib/apns.js";
import { normalizePlan, TRIAL_DAYS } from "./lib/plans.js";
import { billingOn, createCheckoutForSignup, verifyWebhook, createBillingPortalSession } from "./lib/billing.js";
import { initScanner, createScan, listNotes, getNote, notePhoto, retryNote, deleteNote, setTodo, resolveUnclear } from "./lib/scanner.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(HERE, "public");
const PHOTOS = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "photos");
try { fs.mkdirSync(PHOTOS, { recursive: true }); } catch {}
const PORT = process.env.PORT || 3000;
// Build id so installed (home-screen) apps can detect a new deploy and refresh.
const BUILD = process.env.RAILWAY_GIT_COMMIT_SHA || process.env.BUILD_ID || String(Date.now());

ensureDeveloper(); // seed developer + Meridian (agency #1) on first boot

// One-time migrations: merge products that are the same thing in every saved catalog.
// A pair (final expense + whole life, term + mortgage protection) collapses into one entry.
(function mergeDuplicateProducts() {
  const MERGES = [
    { merged: { t: "Final Expense / Whole Life", d: "Permanent coverage that never expires, with guaranteed premiums and cash value you can borrow against. Covers funeral and end-of-life costs so your family isn't left with the bill. Simple approval, no big medical exam." },
      hasMerged: (p) => /final expense\s*\/\s*whole life/i.test(p.t || ""),
      isA: (p) => /final expense/i.test(p.t || "") && !/whole life/i.test(p.t || ""),
      isB: (p) => /^\s*whole life\s*$/i.test(p.t || "") },
    { merged: { t: "Term Life / Mortgage Protection", d: "Affordable protection for a set number of years, ideal while the kids are home or the mortgage is open, so your family keeps the house if something happens to you." },
      hasMerged: (p) => /term\s*(life)?\s*\/\s*mortgage/i.test(p.t || "") || (/term/i.test(p.t || "") && /mortgage/i.test(p.t || "")),
      isA: (p) => /term/i.test(p.t || "") && !/mortgage/i.test(p.t || ""),
      isB: (p) => /mortgage/i.test(p.t || "") && !/term/i.test(p.t || "") },
  ];
  let changed = false;
  for (const a of listAgents()) {
    const prods = a.profile && Array.isArray(a.profile.products) ? a.profile.products : null;
    if (!prods || !prods.length) continue;
    for (const m of MERGES) {
      const aIdx = prods.findIndex(m.isA);
      const bIdx = prods.findIndex(m.isB);
      if (aIdx === -1 && bIdx === -1) continue;
      if (prods.some(m.hasMerged)) {
        // already have the combined entry — just drop any leftover standalone halves
        [aIdx, bIdx].filter((i) => i !== -1).sort((x, y) => y - x).forEach((i) => prods.splice(i, 1));
        changed = true;
        continue;
      }
      const at = aIdx === -1 ? bIdx : bIdx === -1 ? aIdx : Math.min(aIdx, bIdx);
      const other = aIdx === -1 || bIdx === -1 ? -1 : Math.max(aIdx, bIdx);
      prods[at] = { ...m.merged };
      if (other !== -1) prods.splice(other, 1);
      changed = true;
    }
  }
  if (changed) save();
})();

// The Brain: Mathew's private command center. Nodes grouped into regions, everyone wired to him in the middle.
const BRAIN_REGIONS = ["core", "apps", "knowledge", "content", "growth", "ideas"];

const TONALITIES_BODY =
  "The 10 core influencing tonalities (Jordan Belfort, Straight Line). Words are a small part of a call. How you say it carries the certainty. Each one below: the tone, when to use it, and a line to try.\n\n" +
  "1. I care / I really want to know. Upbeat, warm, curious. Use it when you ask questions, especially early, so they feel you actually want the answer and not just a sale. Try: \"So what made you start looking into coverage in the first place?\"\n" +
  "2. I feel your pain. Lower and softer. Use it right after they share something hard, like money stress or a loss, so they stay open instead of guarding up. Try: \"Yeah, I hear you. That is a lot to carry on your own.\"\n" +
  "3. Declarative as a question. A statement with a slight uptick at the end. Use it to land a point while still inviting a yes, so you lead without pushing. Try: \"So you'd want this handled sooner rather than later?\"\n" +
  "4. Mystery and intrigue. Hold a little back. Use it when they are drifting or about to put you off, to make them lean in and want the rest. Try: \"There is one option most people never hear about, but let me ask you something first.\"\n" +
  "5. Scarcity. Hushed and urgent. Use it only when a real reason to act now exists, like age-based pricing. Never fake it. Try: \"The rate you qualify for is based on your age today, and that changes on your next birthday.\"\n" +
  "6. Absolute certainty. Rock solid, zero doubt. Use it at the close and on the main benefit, because your certainty transfers straight to them. Try: \"This will do exactly what you need it to do for your family.\"\n" +
  "7. Utter sincerity. Plain and honest, no sales shine. Use it when trust is the real issue or they have been burned before, and just speak straight. Try: \"Honestly, I am not going to put you in something you do not need.\"\n" +
  "8. The reasonable man. Calm and fair. Use it on objections and when they get defensive, so agreeing with you feels easy and low pressure. Try: \"It makes sense to at least see the numbers before you decide, right?\"\n" +
  "9. Money aside. Said lightly. Use it when price is the stall. Take money off the table for a second to surface whether they actually want it. Try: \"Let's put the money aside for a second. Is this the kind of protection you'd want in place for your family?\"\n" +
  "10. Obviousness. Said like a no-brainer. Use it on the decision itself, so the yes feels like the natural next step and not a leap. Try: \"So of course you'd want your family taken care of. That part is a given.\"\n\n" +
  "Drill one tone at a time until it is automatic. The pitch is about 10 percent words. The rest is tone.";
function brainData() {
  const store = db();
  const now = Date.now();
  const mk = (id, title, region, status, desc, url, x, y) => ({ id, title, region, status, desc, url: url || "", notes: "", x, y, pinned: false, createdAt: now, updatedAt: now });
  if (!store.brain || !Array.isArray(store.brain.nodes)) {
    store.brain = {
      nodes: [
        mk("core", "Mathew", "core", "live", "The center. Everything I build connects to me.", "", 0, 0),
        mk("card", "Meridian OS Card", "apps", "live", "Multi-tenant digital business card and license-verification platform. App #1.", "/dev", -180, -110),
        mk("compliance", "Compliance", "apps", "idea", "Every app gets checked here before it ships.", "", -120, 60),
        mk("academy", "The Playbook", "knowledge", "live", "Your playbook and knowledge base. Tap to open: philosophy, sales, call flow, carriers, objection handling, training.", "", 180, -110),
        mk("osc", "OnlyScreenCrusader", "content", "building", "Marvel and DC TikTok content engine.", "", 170, 130),
      ],
      links: [
        { a: "core", b: "card" }, { a: "core", b: "compliance" }, { a: "core", b: "academy" },
        { a: "core", b: "osc" }, { a: "card", b: "compliance" },
      ],
    };
    save();
  } else {
    // migrate older gold/black brain -> region model, you in the center, drop the quoter
    let changed = false;
    const TYPE2REGION = { core: "core", app: "apps", compliance: "apps", design: "apps", knowledge: "knowledge", idea: "ideas" };
    store.brain.nodes = store.brain.nodes.filter((n) => n.id !== "quoter");
    store.brain.links = (store.brain.links || []).filter((l) => l.a !== "quoter" && l.b !== "quoter");
    for (const n of store.brain.nodes) {
      if (!n.region) { n.region = BRAIN_REGIONS.includes(TYPE2REGION[n.type]) ? TYPE2REGION[n.type] : "ideas"; changed = true; }
      if (n.region === "core" && n.title === "Meridian") { n.title = "Mathew"; changed = true; }
      if (n.id === "card" && (!n.url || /getmeridianos/.test(n.url))) { n.url = "/dev"; changed = true; }
    }
    if (changed) save();
  }
  store.brain.links ||= [];
  // Migrate: money region -> growth, and remove the Robinhood node.
  {
    let mChanged = false;
    if (store.brain.nodes.some((n) => n.id === "robinhood")) {
      store.brain.nodes = store.brain.nodes.filter((n) => n.id !== "robinhood");
      store.brain.links = store.brain.links.filter((l) => l.a !== "robinhood" && l.b !== "robinhood");
      mChanged = true;
    }
    for (const n of store.brain.nodes) { if (n.region === "money") { n.region = "growth"; mChanged = true; } }
    if (mChanged) save();
  }
  // Merge Academy and the Playbook into one: the Academy node opens the Playbook.
  {
    const ac = store.brain.nodes.find((n) => n.id === "academy");
    if (ac) {
      let c = false;
      if (ac.title === "Academy") { ac.title = "The Playbook"; c = true; }
      if (ac.desc === "My playbooks, call flow, carriers, objection handling, training.") {
        ac.desc = "Your playbook and knowledge base. Tap to open: philosophy, sales, call flow, carriers, objection handling, training.";
        c = true;
      }
      if (ac.status === "idea") { ac.status = "live"; c = true; }
      if (c) save();
    }
  }
  // Ensure the PULSE content node exists (idempotent).
  if (!store.brain.nodes.some((n) => n.id === "pulse")) {
    store.brain.nodes.push(mk("pulse", "PULSE", "content", "live", "Content hub: type an idea, get a finished slideshow post. Drafts slides, finds images, writes captions, schedules 3 posts a day, and tracks views.", "https://pulsehq.up.railway.app/v4", 150, 170));
    store.brain.links.push({ a: "core", b: "pulse" });
    save();
  }
  // Notes Scanner node: handwriting in, clean entries saved here (idempotent).
  if (!store.brain.nodes.some((n) => n.id === "scanner")) {
    store.brain.nodes.push(mk("scanner", "I.O. Decipher", "knowledge", "building", "Ingenium One Decipher: snap a page of handwriting and it gets filed here as one clean, organized entry.", "/scan", 230, 20));
    store.brain.links.push({ a: "core", b: "scanner" });
    save();
  }
  store.brain.mig ||= {};
  if (!store.brain.mig.decipherName) {
    const sc = store.brain.nodes.find((n) => n.id === "scanner");
    if (sc && sc.title === "Notes Scanner") { sc.title = "Decipher"; sc.desc = "I.O. Decipher: snap a page of handwriting and it gets filed here as one clean, organized entry."; }
    store.brain.mig.decipherName = true;
    save();
  }
  if (!store.brain.mig.decipherName2) {
    const sc = store.brain.nodes.find((n) => n.id === "scanner");
    if (sc && (sc.title === "Decipher" || sc.title === "Notes Scanner")) { sc.title = "I.O. Decipher"; sc.desc = "Ingenium One Decipher: snap a page of handwriting and it gets filed here as one clean, organized entry."; }
    store.brain.mig.decipherName2 = true;
    save();
  }
  // The Playbook: a readable, nested reference. Sections hold entries. Seed Philosophy > Stoicism.
  if (!Array.isArray(store.brain.playbook)) {
    store.brain.playbook = [
      {
        id: "philosophy", name: "Philosophy",
        entries: [
          {
            id: "stoicism", title: "Stoicism",
            body:
              "The one idea: you cannot control what happens to you, you can only control what you do about it. So pour everything into your part and let the rest go.\n\n" +
              "Two piles. Pile one is yours: your effort, your attitude, your choices, your honesty. Pile two is not yours: outcomes, other people, luck, the past. Live in pile one.\n\n" +
              "Walk in every day holding three lines:\n" +
              "1. I control the reps, my voice, my follow up, and the truth. Nothing else.\n" +
              "2. A no is just information. It does not mean I am bad.\n" +
              "3. Call fifty gets the same me that call one got.\n\n" +
              "Want it, do not need it. The second you need the outcome, people feel it and it costs you. Want it badly, work like it, lean on none of it. The calm one wins.\n\n" +
              "The creed: I run the reps, not the results. A no is just info. Call fifty gets the same me as call one. I want it. I do not need it.",
          },
        ],
      },
    ];
    save();
  }
  // Ensure the Sales section and its core entries exist (idempotent, by id).
  {
    const pb = store.brain.playbook;
    const hasEntry = (eid) => pb.some((s) => s.entries.some((e) => e.id === eid));
    const ensureSales = () => {
      let sec = pb.find((s) => s.id === "sales");
      if (!sec) { sec = { id: "sales", name: "Sales", entries: [] }; pb.push(sec); }
      return sec;
    };
    let pbChanged = false;
    if (!hasEntry("nepq")) {
      ensureSales().entries.push({
        id: "nepq", title: "NEPQ Questions",
        body:
          "NEPQ is Jeremy Miner's model. You do not pitch, you ask questions that let the prospect talk themselves into it. Spend most of the call asking, not telling. The question types, in order:\n\n" +
          "1. Connection. Lower their guard and make it about them, not you. \"What made you look into coverage in the first place?\"\n" +
          "2. Situation. Get the basic facts of where they are now. \"Who do you currently have coverage with, and how long have you had it?\"\n" +
          "3. Problem awareness. Walk them into seeing the gap. \"How is that working for you?\" \"What would you change about it if you could?\"\n" +
          "4. Solution awareness. Let them describe the fix in their own words. \"So what would the right coverage actually look like for your family?\"\n" +
          "5. Consequence. Make the cost of doing nothing real, without pressure. \"If nothing changes, where does that leave your family six months from now?\"\n" +
          "6. Qualifying. Confirm they actually want it. \"Why is getting this handled important to you now?\"\n" +
          "7. Transition. Move from questions to showing the fit. \"Based on everything you just told me, it sounds like this is worth a look. Want me to walk you through it?\"\n" +
          "8. Commitment. Ask with a question, not a push. \"Where do you feel like we should go from here?\"\n\n" +
          "The rule under all of it: ask the right question at the right time, listen to what they mean and not just what they say, and let them close themselves.",
      });
      pbChanged = true;
    }
    if (!hasEntry("tonalities")) {
      ensureSales().entries.push({
        id: "tonalities", title: "The 10 Tonalities",
        body: TONALITIES_BODY,
      });
      pbChanged = true;
    }
    if (pbChanged) save();
  }
  // One-time (Dec 2026, Nexus): make sure every active venture has a node in the Brain.
  // Matches on id or title so nothing he already made gets duplicated.
  store.brain.mig ||= {};
  if (!store.brain.mig.nexusProjectsV1) {
    const now2 = Date.now();
    const has = (id, re) => store.brain.nodes.some((n) => n.id === id || re.test(n.title || ""));
    const seed = [
      ["pulse", /pulse/i, "PULSE", "content", "live", "Content hub: turns ideas into scheduled slideshow posts. Arcanum Studio video editor lives inside at /studio.", "https://pulsehq.up.railway.app", "Small tweaks"],
      ["iocard", /ingenium one card|business card|meridian os card/i, "Ingenium One Card", "apps", "live", "Digital business card with license verification, for any profession. Pitching at $15/month.", "/", "Finish iOS push test, then App Store listing"],
      ["decipher", /decipher|handwriting|scanner/i, "Decipher", "apps", "building", "Bad handwriting scanner. Turns written notes into clean entries filed into the Brain.", "/scan", "Final tweaks"],
      ["liquor", /liquor/i, "Chaldean Liquor Store", "growth", "building", "Liquor store venture. Opening the business bank account.", "", "Open the bank account"],
      ["charging", /charging|vending/i, "Vending and Charging Stations", "growth", "building", "Vending machines and phone charging stations for shops, under YBHOLDINGS LLC.", "", "Line up first shop locations"],
      ["arcanum", /arcanum/i, "Arcanum Supply", "content", "building", "Shopify store. Product videos made in Arcanum Studio inside PULSE.", "", "Small tweaks"],
    ];
    const ANG = { apps: -90, knowledge: -18, content: 54, growth: 126, ideas: 198 };
    seed.forEach(([id, re, title, region, status, desc, url, next], i) => {
      if (has(id, re)) {
        const n = store.brain.nodes.find((x) => x.id === id || re.test(x.title || ""));
        if (n && !n.next) n.next = next;
        if (n && id === "iocard" && /meridian os card/i.test(n.title)) n.title = title; // platform is Ingenium One now
        return;
      }
      const a = ((ANG[region] || 0) + (i % 3 - 1) * 22) * Math.PI / 180;
      store.brain.nodes.push({ id, title, region, status, desc, url, notes: "", next, x: Math.round(Math.cos(a) * 260), y: Math.round(Math.sin(a) * 260), pinned: false, createdAt: now2, updatedAt: now2 });
      store.brain.links.push({ a: "core", b: id });
    });
    // tie related ventures together
    const link = (a, b) => { if (store.brain.nodes.some((n) => n.id === a) && store.brain.nodes.some((n) => n.id === b) && !store.brain.links.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))) store.brain.links.push({ a, b }); };
    link("pulse", "arcanum"); link("decipher", "academy"); link("liquor", "charging");
    store.brain.mig.nexusProjectsV1 = true;
    save();
  }
  // One-time (Dec 2026, Nexus v2): starter metrics + prioritized checklist per project. Editable in Nexus.
  if (!store.brain.mig.nexusTrackV1) {
    const M = (name, unit, kind) => ({ id: crypto.randomBytes(4).toString("hex"), name, unit, kind });
    const T = (text, pri) => ({ id: crypto.randomBytes(5).toString("hex"), text, pri, done: false, doneAt: 0, due: 0, createdAt: Date.now() });
    const plan = {
      iocard: { tasks: [T("Update to TestFlight build 13, allow notifications, and test a lead push", 1), T("Fill the App Store listing (screenshots, description, privacy) and submit", 2), T("Turn Stripe from test to live when ready to launch", 3)] },
      pulse: { metrics: [M("Posts published", "#", "sum"), M("Views", "#", "sum"), M("Followers", "#", "level"), M("Engagement rate", "%", "level")], tasks: [T("Finish the small tweaks", 3)] },
      decipher: { tasks: [T("Finish the final tweaks", 2)] },
      liquor: { metrics: [M("Sales", "$", "sum"), M("Transactions", "#", "sum"), M("Average ticket", "$", "level"), M("Inventory spend", "$", "sum")], tasks: [T("Open the business bank account", 1)] },
      charging: { metrics: [M("Revenue", "$", "sum"), M("Machines placed", "#", "level"), M("Vends and charges", "#", "sum"), M("Repair and restock cost", "$", "sum")], tasks: [T("Fix up the first machines", 2), T("Line up the first shop locations", 2)] },
      arcanum: { metrics: [M("Revenue", "$", "sum"), M("Orders", "#", "sum"), M("Store visits", "#", "sum"), M("Ad spend", "$", "sum")], tasks: [T("Finish the small tweaks", 3)] },
      osc: { metrics: [M("Followers", "#", "level"), M("Views", "#", "sum"), M("Posts", "#", "sum")] },
    };
    for (const [id, p] of Object.entries(plan)) {
      const RX = { iocard: /ingenium one card|meridian os card/i, pulse: /pulse/i, decipher: /decipher/i, liquor: /liquor/i, charging: /charging|vending/i, arcanum: /arcanum/i, osc: /onlyscreencrusader/i };
      const n = store.brain.nodes.find((x) => x.id === id) || (id === "iocard" && store.brain.nodes.find((x) => x.id === "card")) || store.brain.nodes.find((x) => x.region !== "core" && RX[id].test(x.title || ""));
      if (!n) continue;
      if (p.metrics && !(n.metrics || []).length) n.metrics = p.metrics;
      if (p.tasks && !(n.tasks || []).length) n.tasks = p.tasks;
    }
    store.brain.mig.nexusTrackV1 = true;
    save();
  }
  // One-time (Dec 6 2026): OnlyScreenCrusader tasks from the 30-day review, picked by Matt.
  if (!store.brain.mig.oscReviewTasksV1) {
    const n = store.brain.nodes.find((x) => x.id === "osc") || store.brain.nodes.find((x) => /onlyscreencrusader/i.test(x.title || ""));
    if (n) {
      n.tasks ||= [];
      const add = (text, pri) => { if (!n.tasks.some((t) => t.text === text)) n.tasks.push({ id: crypto.randomBytes(5).toString("hex"), text, pri, done: false, doneAt: 0, due: 0, createdAt: Date.now() }); };
      add("Bring back clip edits 2 to 3 times a week (PULSE Studio)", 2);
      add("Ask questions about the viewer in every caption: pick one, A or B, which one are you", 3);
      add("Start the weekly numbered Gauntlet series and end each with \"Follow for next week's matchup\"", 3);
      add("Post 1 to 2 a day and spend the saved time on the cover slide and first line", 3);
      add("Put one real opinion in every caption", 3);
      add("Pin the symbiote post to the profile", 3);
      add("Make more top 10 power rankings (electricity hit 36k)", 3);
      if (n.status === "idea") n.status = "building";
      n.updatedAt = Date.now();
    }
    store.brain.mig.oscReviewTasksV1 = true;
    save();
  }
  // One-time (Dec 6 2026): Matt's step-by-step for the gold redesign + first-time guided tour (PLAN-redesign-and-tour.md).
  if (!store.brain.mig.iocardTourV1) {
    const n = store.brain.nodes.find((x) => x.id === "iocard") || store.brain.nodes.find((x) => x.region !== "core" && /ingenium one card|meridian os card/i.test(x.title || ""));
    if (n) {
      n.tasks ||= [];
      const add = (text, pri) => { if (!n.tasks.some((t) => t.text === text)) n.tasks.push({ id: crypto.randomBytes(5).toString("hex"), text, pri, done: false, doneAt: 0, due: 0, createdAt: Date.now() }); };
      add("Step 1: Decide if the Apple Wallet tour step goes on now or waits until Wallet works (it starts off, you can flip it in /dev)", 1);
      add("Step 2: Look at the redesigned dashboard screenshots (Home, CRM, Reviews, Chat, Calendar, Verify) and send any changes", 1);
      add("Step 3: Look at the redesigned card screenshots and send any changes", 1);
      add("Step 4: Open the tour preview Claude sends and tap through every step", 2);
      add("Step 5: Open /dev, go to Tutorial, change one step's text to test the editor", 2);
      add("Step 6: Tell Claude 'push it' to make the redesign and tour live", 2);
      add("Step 7: After it deploys, make a test signup and check the tour shows once, then delete the test account", 2);
      add("Step 8: Open your own dashboard and check the tour does NOT pop up for you", 3);
      add("Push 1: Open Codemagic and check if build 14 is green. If it's red, send Claude a screenshot", 1);
      add("Push 2: App Store Connect > TestFlight > build 14: answer export compliance with 'None of the algorithms' and add it to the Me group", 1);
      add("Push 3: On your iPhone, open TestFlight, update Ingenium One to build 14, open it, and allow notifications", 1);
      add("Push 4: In the app go to Settings > Security > Notifications, tap 'Send a test notification', and send Claude a screenshot of what it says", 1);
      add("Wallet 1: Apple Developer > Certificates, IDs & Profiles > Identifiers > + > Pass Type IDs. Description Ingenium One Card, ID pass.com.ingeniumone.card", 2);
      add("Wallet 2: Ask Claude for the certificate request file, then make a Pass Type ID Certificate with it and download the .cer into Downloads", 2);
      add("Wallet 3: Tell Claude it's downloaded. Claude gives you the Railway values to paste (Claude never sees them in chat)", 2);
      add("Wallet 4: Claude builds Add to Apple Wallet. Tap it on your iPhone card and check the pass looks right", 2);
      n.next = "Gold redesign, then the first-time guided tour";
      n.updatedAt = Date.now();
    }
    store.brain.mig.iocardTourV1 = true;
    save();
  }
  // One-time (Dec 6 2026): Matt wants the TikTok stats, 30-day review and content tasks under PULSE, not OnlyScreenCrusader.
  if (!store.brain.mig.oscToPulseV1) {
    const osc = store.brain.nodes.find((x) => x.id === "osc") || store.brain.nodes.find((x) => /onlyscreencrusader/i.test(x.title || ""));
    const pulse = store.brain.nodes.find((x) => x.id === "pulse") || store.brain.nodes.find((x) => x.region !== "core" && /^pulse$/i.test((x.title || "").trim()));
    if (osc && pulse && osc !== pulse) {
      pulse.tasks ||= [];
      for (const t of (osc.tasks || [])) if (!pulse.tasks.some((x) => x.text === t.text)) pulse.tasks.push(t);
      osc.tasks = [];
      const fromFeed = new Set((osc.metrics || []).filter((m) => m.src === "metricool").map((m) => m.id));
      osc.metrics = (osc.metrics || []).filter((m) => !fromFeed.has(m.id));
      osc.log = (osc.log || []).filter((e) => !fromFeed.has(e.m) && e.src !== "metricool");
      delete osc.feed; delete osc.review;
      pulse.updatedAt = Date.now();
    }
    store.brain.mig.oscToPulseV1 = true;
    save();
  }
  // One-time: refresh tonalities to the version with a how-to on each. Runs once.
  store.brain.mig ||= {};
  if (!store.brain.mig.tonHowToV1) {
    for (const s of store.brain.playbook) {
      for (const e of s.entries) {
        if (e.id === "tonalities") e.body = TONALITIES_BODY;
      }
    }
    store.brain.mig.tonHowToV1 = true;
    save();
  }
  return store.brain;
}

// Separate login for the Brain, its own cookie so it is independent of the card console.
const BRAIN_COOKIE = process.env.INSECURE_COOKIES === "1" ? "mc_brain" : "__Host-mc_brain";
const BRAIN_SECURE = process.env.INSECURE_COOKIES !== "1";
const BRAIN_PASSCODE = process.env.BRAIN_PASSCODE || process.env.ADMIN_PASSCODE || "EaxySplitz2";
function brainSecret() { const d = db(); if (!d.secret) { d.secret = crypto.randomBytes(48).toString("hex"); save(); } return d.secret; }
function makeBrainCookie() {
  const payload = Buffer.from(JSON.stringify({ r: "brain", x: Date.now() + 72 * 3600e3 })).toString("base64url");
  const sig = crypto.createHmac("sha256", brainSecret()).update(payload).digest("base64url");
  return `${BRAIN_COOKIE}=${payload}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${72 * 3600}` + (BRAIN_SECURE ? "; Secure" : "");
}
const clearBrainCookie = `${BRAIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` + (BRAIN_SECURE ? "; Secure" : "");
function brainAuthed(req) {
  const raw = parseCookies(req.headers.cookie || "")[BRAIN_COOKIE];
  if (!raw) return false;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig) return false;
  const expect = crypto.createHmac("sha256", brainSecret()).update(payload).digest();
  let got; try { got = Buffer.from(sig, "base64url"); } catch { return false; }
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return false;
  let d; try { d = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { return false; }
  return Date.now() <= d.x && d.r === "brain";
}
function ctEqual(a, b) { const A = Buffer.from(String(a)), B = Buffer.from(String(b)); return A.length === B.length && crypto.timingSafeEqual(A, B); }

// ---------- Nexus: tasks close themselves when the work ships ----------
// Every task gets a short code (T + 4 hex). A commit message that says "Done T4F2"
// (also: closes / fixed / finished) marks that task done (codes look like T4F2A). Sources: the commit Railway
// just deployed (no setup) and a GitHub webhook for his other repos.
function newTaskCode() {
  const used = new Set(); try { for (const n of (db().brain?.nodes || [])) for (const t of (n.tasks || [])) used.add(t.code); } catch {}
  let c; do { c = "T" + crypto.randomBytes(2).toString("hex").toUpperCase(); } while (used.has(c));
  return c;
}
function ensureTaskCodes(b) {
  let changed = false;
  for (const n of b.nodes) for (const t of (n.tasks || [])) if (!/^T[0-9A-F]{4}$/.test(t.code || "")) { t.code = newTaskCode(); changed = true; }
  return changed;
}
const DONE_RX = /\b(?:done|closes?|closed|fix(?:es|ed)?|finish(?:es|ed)?|complete[sd]?)\b[:\s]*((?:#?T[0-9A-F]{4}[\s,&and]*)+)/gi;
function codesIn(msg) {
  const out = new Set(); let m; DONE_RX.lastIndex = 0;
  while ((m = DONE_RX.exec(String(msg || "")))) for (const c of m[1].toUpperCase().match(/T[0-9A-F]{4}/g) || []) out.add(c);
  return [...out];
}
function autoCloseFromCommits(commits, repo) {
  const b = brainData(); b.auto ||= { seen: [], log: [] }; ensureTaskCodes(b);
  const closed = [];
  for (const cm of commits) {
    const sha = String(cm.sha || "").slice(0, 40);
    if (sha && b.auto.seen.includes(sha)) continue;
    for (const code of codesIn(cm.message)) {
      for (const n of b.nodes) {
        const t = (n.tasks || []).find((x) => x.code === code && !x.done);
        if (!t) continue;
        t.done = true; t.doneAt = Date.now(); t.doneBy = { src: "commit", ref: sha.slice(0, 7), repo: str(repo, 80) };
        n.updatedAt = Date.now();
        closed.push({ t: Date.now(), code, text: t.text, project: n.title, repo: str(repo, 80), ref: sha.slice(0, 7), msg: str(String(cm.message || "").split("\n")[0], 140) });
      }
    }
    if (sha) b.auto.seen.unshift(sha);
  }
  b.auto.seen = b.auto.seen.slice(0, 400);
  if (closed.length) b.auto.log = [...closed, ...b.auto.log].slice(0, 200);
  save();
  return closed;
}
function githubHookSecret() { const b = brainData(); b.auto ||= { seen: [], log: [] }; if (!b.auto.secret) { b.auto.secret = crypto.randomBytes(24).toString("hex"); save(); } return b.auto.secret; }

// Brain API: its own login, its own data. Not tied to the card.
async function handleBrain(sub, method, body, req) {
  if (sub === "login" && method === "POST") {
    if (!ctEqual(String(body.passcode || ""), BRAIN_PASSCODE)) return { status: 401, data: { error: "Wrong passcode." } };
    return { status: 200, data: { ok: true }, cookie: makeBrainCookie() };
  }
  if (sub === "logout" && method === "POST") return { status: 200, data: { ok: true }, cookie: clearBrainCookie };
  if (!brainAuthed(req) && !devSession(req)) return { status: 401, data: { error: "Locked." } };

  if (sub === "" && method === "GET") {
    const b0 = brainData(); if (ensureTaskCodes(b0)) save();
    const { notes, scanGlossary, auto, ...rest } = b0;
    return { status: 200, data: { ...rest, autoLog: (auto && auto.log || []).slice(0, 30) } };
  }
  if (sub === "automation" && method === "GET") {
    if (!devSession(req)) return { status: 401, data: { error: "Developer sign-in required." } };
    return { status: 200, data: { hookPath: "/api/nexus/github", secret: githubHookSecret(), deployed: { sha: (process.env.RAILWAY_GIT_COMMIT_SHA || "").slice(0, 7), repo: process.env.RAILWAY_GIT_REPO_NAME || "meridian-OS" } } };
  }

  // Notes Scanner
  if (method === "POST" && (sub === "scan" || sub.startsWith("note/")) && !sameOrigin(req)) return { status: 403, data: { error: "Not allowed" } };
  if (sub === "scan" && method === "POST") return createScan(body);
  if (sub === "notes" && method === "GET") return listNotes();
  if (sub.startsWith("note/") && method === "GET") return getNote(sub.slice(5));
  if (sub === "note/retry" && method === "POST") return retryNote(body.id);
  if (sub === "note/delete" && method === "POST") return deleteNote(body.id);
  if (sub === "note/todo" && method === "POST") return setTodo(body.id, body.i, body.done);
  if (sub === "note/unclear" && method === "POST") return resolveUnclear(body.id, body.i, body.fix);

  if (sub === "node" && method === "POST") {
    const b = brainData();
    const id = String(body.id || "").trim();
    const clean = {
      title: str(body.title, 80) || "Untitled",
      region: BRAIN_REGIONS.includes(body.region) && body.region !== "core" ? body.region : "ideas",
      status: ["live", "building", "idea", "paused"].includes(body.status) ? body.status : "idea",
      desc: str(body.desc, 2000), url: str(body.url, 400), notes: str(body.notes, 4000), next: str(body.next, 300),
    };
    let node = id && b.nodes.find((n) => n.id === id);
    if (node) { if (node.region === "core") delete clean.region; Object.assign(node, clean, { updatedAt: Date.now() }); }
    else {
      node = { id: crypto.randomBytes(6).toString("hex"), ...clean, x: Number(body.x) || 0, y: Number(body.y) || 0, pinned: false, createdAt: Date.now(), updatedAt: Date.now() };
      b.nodes.push(node);
      b.links.push({ a: "core", b: node.id });
      if (body.linkTo && body.linkTo !== "core" && b.nodes.some((n) => n.id === body.linkTo)) b.links.push({ a: body.linkTo, b: node.id });
    }
    save();
    return { status: 200, data: { ok: true, node } };
  }
  // Per-project checklist + analytics (stored on the Brain node)
  if (sub === "node/tasks" && method === "POST") {
    const node = brainData().nodes.find((n) => n.id === String(body.id || ""));
    if (!node) return { status: 404, data: { error: "Project not found" } };
    node.tasks = (Array.isArray(body.tasks) ? body.tasks : []).slice(0, 300).map((t) => ({
      id: str(t.id, 24) || crypto.randomBytes(5).toString("hex"), code: /^T[0-9A-F]{4}$/.test(t.code || "") ? t.code : newTaskCode(), text: str(t.text, 240) || "Untitled",
      pri: [1, 2, 3, 4].includes(Number(t.pri)) ? Number(t.pri) : 3, done: !!t.done,
      doneAt: t.done ? (Number(t.doneAt) || Date.now()) : 0, due: Number(t.due) || 0, createdAt: Number(t.createdAt) || Date.now(),
      doneBy: t.done && t.doneBy && typeof t.doneBy === "object" ? { src: str(t.doneBy.src, 20), ref: str(t.doneBy.ref, 80), repo: str(t.doneBy.repo, 80) } : null,
    }));
    node.updatedAt = Date.now(); save();
    return { status: 200, data: { ok: true, tasks: node.tasks } };
  }
  if (sub === "node/metrics" && method === "POST") {
    const node = brainData().nodes.find((n) => n.id === String(body.id || ""));
    if (!node) return { status: 404, data: { error: "Project not found" } };
    node.metrics = (Array.isArray(body.metrics) ? body.metrics : []).slice(0, 12).map((m) => ({
      id: str(m.id, 24) || crypto.randomBytes(4).toString("hex"), name: str(m.name, 40) || "Metric",
      unit: ["$", "#", "%"].includes(m.unit) ? m.unit : "#", kind: m.kind === "level" ? "level" : "sum",
      ...(m.src === "metricool" ? { src: "metricool" } : {}),
    }));
    const ids = new Set(node.metrics.map((m) => m.id));
    node.log = (node.log || []).filter((e) => ids.has(e.m));
    save();
    return { status: 200, data: { ok: true, metrics: node.metrics, log: node.log } };
  }
  if (sub === "node/log" && method === "POST") {
    const node = brainData().nodes.find((n) => n.id === String(body.id || ""));
    if (!node) return { status: 404, data: { error: "Project not found" } };
    node.log ||= [];
    if (body.remove) { node.log = node.log.filter((e) => e.id !== String(body.remove)); save(); return { status: 200, data: { ok: true, log: node.log } }; }
    if (!(node.metrics || []).some((m) => m.id === body.m)) return { status: 400, data: { error: "Unknown metric" } };
    const v = Number(body.v); if (!Number.isFinite(v)) return { status: 400, data: { error: "Enter a number" } };
    node.log.unshift({ id: crypto.randomBytes(5).toString("hex"), m: String(body.m), v, t: Number(body.t) || Date.now(), note: str(body.note, 120) });
    node.log = node.log.slice(0, 3000); save();
    return { status: 200, data: { ok: true, log: node.log } };
  }
  if (sub === "node/delete" && method === "POST") {
    const b = brainData();
    const node = b.nodes.find((n) => n.id === String(body.id || ""));
    if (node && node.region === "core") return { status: 400, data: { error: "You can't delete the center." } };
    b.nodes = b.nodes.filter((n) => n.id !== String(body.id || ""));
    b.links = b.links.filter((l) => l.a !== body.id && l.b !== body.id);
    save();
    return { status: 200, data: { ok: true } };
  }
  if (sub === "link" && method === "POST") {
    const b = brainData();
    const a = String(body.a || ""), c = String(body.b || "");
    if (a === c || !b.nodes.some((n) => n.id === a) || !b.nodes.some((n) => n.id === c)) return { status: 400, data: { error: "Bad link." } };
    const i = b.links.findIndex((l) => (l.a === a && l.b === c) || (l.a === c && l.b === a));
    if (body.remove) { if (i !== -1) b.links.splice(i, 1); } else if (i === -1) b.links.push({ a, b: c });
    save();
    return { status: 200, data: { ok: true } };
  }
  if (sub === "layout" && method === "POST") {
    const b = brainData();
    for (const p of (Array.isArray(body.positions) ? body.positions : [])) {
      const n = b.nodes.find((x) => x.id === p.id);
      if (n) { n.x = Number(p.x) || 0; n.y = Number(p.y) || 0; if (typeof p.pinned === "boolean") n.pinned = p.pinned; }
    }
    save();
    return { status: 200, data: { ok: true } };
  }
  if (sub === "playbook" && method === "POST") {
    const b = brainData();
    const rid = () => crypto.randomBytes(4).toString("hex");
    const secs = Array.isArray(body.sections) ? body.sections : [];
    b.playbook = secs.slice(0, 40).map((s) => ({
      id: str(s.id, 40) || rid(),
      name: str(s.name, 80) || "Untitled",
      entries: (Array.isArray(s.entries) ? s.entries : []).slice(0, 200).map((e) => ({
        id: str(e.id, 40) || rid(),
        title: str(e.title, 120) || "Untitled",
        body: str(e.body, 20000),
      })),
    }));
    save();
    return { status: 200, data: { ok: true, playbook: b.playbook } };
  }
  return { status: 404, data: { error: "Not found" } };
}

// ---------- small helpers ----------
const sendJSON = (res, status, data, headers = {}) =>
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(JSON.stringify(data));

// Locked-out response body. who = 'agent' | 'owner'.
function lockedBody(until, who) {
  const hrs = Math.max(1, Math.ceil((until - Date.now()) / 3600e3));
  const contact = who === "agent" ? "your agency owner or the Meridian OS admin" : "the Meridian OS admin";
  return { error: `Too many failed attempts — this account is locked for security. Try again in about ${hrs}h, or ask ${contact} to unlock you.`, locked: true, until };
}

function readBody(req, max = 1e6) {
  return new Promise((resolve) => {
    let b = ""; req.on("data", (c) => { b += c; if (b.length > max) req.destroy(); });
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}
function who(req) {
  const xff = (req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return { ip: xff || req.socket.remoteAddress || "unknown", place: "Unknown location", device: describeDevice(req.headers["user-agent"] || "") };
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
function originOf(req) { const proto = (req.headers["x-forwarded-proto"] || "https").split(",")[0]; return `${proto}://${req.headers.host}`; }
const firstName = (n) => String(n || "").trim().split(/\s+/)[0] || "there";

// Auto-send a welcome email to a new agent (no-op unless email is configured). Returns true if sent.
async function emailAgentWelcome(agent, tempPass, req) {
  const card = `${originOf(req)}/a/${agent.slug}`;
  const subject = `Your ${agent.profile.brand || "Meridian"} card is ready`;
  const text = `Hey ${firstName(agent.profile.name)} — your digital business card is ready.\n\n` +
    `1) Open ${card}/admin\n2) Sign in with: ${agent.profile.email} / ${tempPass}\n3) Set your own password, confirm your info, and you're live.\n\n` +
    `Your card to text out: ${card}\nTip: open it on your phone, Share → Add to Home Screen for the icon.\n\nPowered by ${platformBrand()}`;
  const html = welcomeEmailHTML({ name: agent.profile.name, signinUrl: `${card}/admin`, loginEmail: agent.profile.email, password: tempPass, cardUrl: card, origin: originOf(req) });
  return await sendEmail(agent.profile.email, subject, text, html);
}
// Light per-IP throttle so the public signup endpoint can't be spammed into
// creating junk agencies. In-memory, best-effort; resets on restart.
const _signupHits = new Map();
function _clientIp(req) { return String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || (req.socket && req.socket.remoteAddress) || "?"; }
function signupThrottled(req) { const now = Date.now(); const arr = (_signupHits.get(_clientIp(req)) || []).filter((t) => now - t < 36e5); return arr.length >= 5; }
function signupRecord(req) { const ip = _clientIp(req); const now = Date.now(); const arr = (_signupHits.get(ip) || []).filter((t) => now - t < 36e5); arr.push(now); _signupHits.set(ip, arr); }

async function emailOwnerWelcome(agency, email, pass, req) {
  const subject = `You're set up on ${platformBrand()} — ${agency.name}`;
  const text = `Your agency dashboard is ready.\n\n1) Open ${originOf(req)}/owner\n2) Sign in with: ${email} / ${pass}\n3) Change your password and add your agents.\n\nPowered by ${platformBrand()}`;
  const html = welcomeEmailHTML({ name: agency.name, signinUrl: `${originOf(req)}/owner`, loginEmail: email, password: pass, cardUrl: null, origin: originOf(req) });
  return await sendEmail(email, subject, text, html);
}
// ---------- Stripe webhook (raw body + signature verify + license mapping) ----------
// Read the exact bytes Stripe sent. Never parses to JSON (that would break the
// signature check). Caps size so a huge body can't exhaust memory.
function readRawBody(req, max = 1e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let len = 0;
    req.on("data", (c) => { len += c.length; if (len > max) { req.destroy(); reject(new Error("too large")); return; } chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Resolve the self-serve agency an event belongs to. Prefers the agency id we put
// in metadata; falls back to the stored Stripe customer id. Returns null when the
// event does not map to a real self-serve agency we manage. The seed Meridian
// agency has no stripeCustomerId and is never given one, so it can never match.
function agencyForStripeEvent(obj) {
  const metaId = obj && obj.metadata && obj.metadata.agencyId;
  if (metaId) { const a = getAgency(metaId); if (a) return a; }
  const cust = obj && (typeof obj.customer === "string" ? obj.customer : (obj.customer && obj.customer.id));
  if (cust) { const a = getAgencyByStripeCustomer(cust); if (a) return a; }
  return null;
}

// Email the agency owner AND the developer when a payment fails, so a paying
// customer does not silently lose access. Best-effort; never throws.
async function emailPaymentFailed(agency) {
  try {
    const dev = getDeveloper();
    const to = [agency.ownerEmail, dev && dev.email].filter(Boolean);
    if (!to.length) return;
    const subject = `Payment failed for ${agency.name} on ${platformBrand()}`;
    const text = `A subscription payment for ${agency.name} did not go through.\n\n` +
      `Access to the owner dashboard is paused until a payment succeeds. Existing cards already shared with clients keep working.\n\n` +
      `Fix it: open ${platformBrand()}, sign in as the agency owner, and update the card on file.\n\nPowered by ${platformBrand()}`;
    for (const addr of [...new Set(to)]) { try { await sendEmail(addr, subject, text); } catch (_) {} }
  } catch (_) {}
}

// Map a verified Stripe event onto the agency license. Trap-aware: to turn an
// agency OFF we set licenseUntil to NOW (a past instant once time moves on), never
// { clear:true } (which would mean unlimited access). Only ever touches agencies
// that carry a stored stripeCustomerId AND were created self-serve.
async function applyStripeEvent(event) {
  const type = event && event.type;
  const obj = (event && event.data && event.data.object) || {};
  const agency = agencyForStripeEvent(obj);
  if (!agency) return;                              // not one of ours -> ignore
  if (agency.signupSource !== "signup") return;     // never the seed/dev agency
  if (!agency.stripeCustomerId) return;             // not a billed self-serve agency yet
  const now = Date.now();
  const DAY_MS = 86400000;
  switch (type) {
    case "checkout.session.completed":
    case "customer.subscription.created": {
      // Trial has begun (card captured). Keep the 7-day window and record the sub id.
      const subId = (typeof obj.subscription === "string" ? obj.subscription : null) || (type === "customer.subscription.created" ? obj.id : null);
      setAgencyStripe(agency.id, { customerId: agency.stripeCustomerId, subId: subId || undefined });
      setAgencyLicense(agency.id, { until: now + 7 * DAY_MS });
      break;
    }
    case "invoice.payment_succeeded":
      // Paid for the period. Give ~33 days (a month plus a few days of grace).
      setAgencyLicense(agency.id, { until: now + 33 * DAY_MS });
      break;
    case "invoice.payment_failed":
      setAgencyLicense(agency.id, { until: now });   // past -> agencyLicensed() false
      await emailPaymentFailed(agency);
      break;
    case "customer.subscription.deleted":
      setAgencyLicense(agency.id, { until: now });   // canceled -> lock the dashboard
      break;
    default:
      break;                                         // ignore everything else
  }
}

async function handleStripeWebhook(req, res) {
  if (!billingOn()) { res.writeHead(400).end("billing off"); return; }
  let raw;
  try { raw = await readRawBody(req); } catch { res.writeHead(400).end("bad body"); return; }
  const sig = req.headers["stripe-signature"] || "";
  let event;
  try { event = await verifyWebhook(raw, sig); } catch { res.writeHead(400).end("bad signature"); return; }
  try { await applyStripeEvent(event); } catch (_) { /* never fail the webhook on a mapping error */ }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ received: true }));
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".json": "application/json" };
function serveMedia(req, res, file) {
  let st; try { st = fs.statSync(file); } catch { return res.writeHead(404).end("Not found"); }
  const type = file.endsWith(".mp4") ? "video/mp4" : "image/jpeg";
  const head = { "content-type": type, "accept-ranges": "bytes", "cache-control": "public, max-age=86400" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (m && (m[1] || m[2])) {
    let start = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
    let end = m[1] && m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (start < 0) start = 0;
    if (end >= st.size) end = st.size - 1;
    if (start > end) return res.writeHead(416, { "content-range": "bytes */" + st.size }).end();
    res.writeHead(206, { ...head, "content-range": "bytes " + start + "-" + end + "/" + st.size, "content-length": end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...head, "content-length": st.size });
  fs.createReadStream(file).pipe(res);
}
function serveStatic(res, file, cache = "public, max-age=3600") {
  try {
    const buf = fs.readFileSync(file);
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": cache }).end(buf);
  } catch { res.writeHead(404).end("Not found"); }
}
const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);
const num = (v) => Math.min(1e9, Math.max(0, Math.round((Number(v) || 0) * 100) / 100));

function appendLog(list, entry, max) { list.unshift(entry); if (list.length > max) list.length = max; }

// ---------- session resolution ----------
function session(req) { return readSession(req.headers.cookie); }
function devSession(req) { const s = session(req); return s && s.r === "dev" ? s : null; }
// Owner session carries the agency id. Returns the agency, or null.
function ownerSession(req) { if (isPlatformFrozen()) return null; const s = session(req); if (!s || s.r !== "owner") return null; const ag = getAgency(s.id); return ag || null; }
function agentSession(req) {
  if (isPlatformFrozen()) return null;
  const s = session(req); if (!s || s.r !== "agent") return null;
  const a = getAgent(s.id); if (!a) return null;
  if (a.sessionsValidAfter && s.x - 12 * 3600e3 < a.sessionsValidAfter) return null;
  return a;
}

// ====================================================================
// PUBLIC CARD DATA  (/a/:slug/api/card)
// ====================================================================
async function handleCard(agent, url, req) {
  const P = normalizeProfile(agent.profile);
  const settings = normalizeSettings(agent.settings);
  const k = url.searchParams.get("k");
  const poll = url.searchParams.get("p") === "1";
  // Don't count the owner's or a member's own opens, or previews, as real views.
  // A real prospect is never signed in to the app; only you and your team carry a session.
  const viewerIsInternal = !!agentSession(req) || !!ownerSession(req) || url.searchParams.get("preview") === "1";
  const noLog = poll || viewerIsInternal;
  const w = who(req);
  const visit = { t: Date.now(), ...w, link: null, linkName: "Main link", view: settings.defaultAudience, flag: null };
  let fields, revoked = false, limited = false;

  if (!k && settings.mainLimited) { limited = true; visit.view = "limited"; visit.flag = "Main link is paused"; }
  else if (k) {
    const link = /^[A-Za-z0-9_-]{16,64}$/.test(k) ? agent.links[k] : null;
    const expired = link && link.expires && Date.now() > link.expires;
    visit.link = link ? k : "unknown";
    visit.linkName = link ? link.name : "Unknown / deleted link";
    if (!link || !link.active || expired) {
      revoked = true; visit.view = "blocked";
      visit.flag = !link ? "Tried a link that doesn't exist" : expired ? "Tried an expired link" : "Tried a link you turned off";
    } else {
      const paused = link.paused || link.audience === "limited";
      visit.view = paused ? "limited" : link.audience;
      if (paused) limited = true;
      else fields = link.audience === "custom" ? link.fields : settings.audiences[link.audience]?.fields;
      if (!noLog) {
        const sig = w.ip + "|" + w.device;
        link.seen = link.seen || [];
        if (!link.seen.includes(sig)) { if (link.seen.length) visit.flag = "Opened from a new device or location"; link.seen = [sig, ...link.seen].slice(0, 20); }
        link.views = (link.views || 0) + 1; link.lastViewed = Date.now(); link.places = link.seen.length;
      }
    }
  }
  if (!noLog) { appendLog(agent.visits, visit, 1000); save(); }

  const agc = agencyOf(agent);
  const compliance = [getDeveloper().compliance, agc && agc.compliance].filter(Boolean).join("\n\n");
  // Borrowed-license (additive, default = today): an unlicensed agent tied to a licensed
  // manager in the same agency shows a real verified license using the MANAGER's NPN/states.
  // The agent's own name still fronts the card. Any missing/invalid link falls back to today.
  let licP = P, borrowed = false;
  if (agent.licensed === false && agent.managerId) {
    try {
      const mgr = getAgent(agent.managerId);
      if (mgr && mgr.agencyId === agent.agencyId && mgr.licensed !== false) { licP = normalizeProfile(mgr.profile); borrowed = true; }
    } catch { /* fall back to today's unlicensed behavior */ }
  }
  const licensed = agent.licensed !== false || borrowed; // true once their own OR a borrowed manager license backs the card
  const base = { name: P.name, title: displayTitle(P, licensed), brand: P.brand, licensed, photo: agent.photoVer ? `/a/${agent.slug}/photo.jpg?v=${agent.photoVer}` : null, compliance, ver: agent.cardVer || 0 };
  if (revoked) return { ...base, revoked: true, f: {} };
  if (limited) return { ...base, limited: true, f: {} };
  if (!fields) fields = settings.audiences[settings.defaultAudience]?.fields || {};
  // An unlicensed agent never shows an NPN, state licenses, or the verify-license flow.
  if (!licensed) fields = { ...fields, npn: false, states: false };
  const out = { ...base, f: { ...fields } };
  if (fields.phone) { out.phone = P.phone; out.phoneTel = P.phoneTel; }
  if (fields.email) out.email = P.email;
  if (fields.npn) out.npn = licP.npn;
  if (!fields.npn) out.f.nipr = false;
  if (fields.states) out.states = statesFor(licP.states, licP.npn, licP.name);
  if (fields.promise) out.promises = P.promises;
  if (fields.products) out.products = P.products;
  if (P.socials && P.socials.length) out.socials = P.socials;
  if (P.website) out.website = P.website;
  if (P.address) out.address = P.address;
  out.designV2 = agent.cardV2 === true;
  if (out.designV2) {
    const ap = normalizeAppearance(agent.appearance);
    const agencyAccent = (agc && agc.brand && agc.brand.accent) || "#d4af37";
    const individual = agent.individual === true;
    out.appearance = {
      colors: resolveCardColors(agencyAccent, ap, individual),
      style: ap.style, shape: ap.shape, font: ap.font, layout: ap.layout,
      elements: ap.elements,
    };
  }
  return out;
}

async function handleQuote(agent, body, req, owner = agent) {
  const w = who(req);
  const kind = body.kind === "appointment" ? "appointment" : "quote";
  // Two-step quote→booking: the booking step re-posts with the same ref to add the time.
  const ref = str(body.ref, 40);
  if (ref) {
    const existing = (agent.quotes || []).find((q) => q.ref === ref);
    if (existing) {
      if (body.when) existing.when = str(body.when, 40);
      if (body.slot) existing.slot = str(body.slot, 30);
      save();
      return { ok: true, updated: true };
    }
  }
  // A brand-new request must carry a way to reach back, or it is dropped (not stored, no email).
  const _ph = str(body.phone || body.contact, 40).trim();
  const _em = str(body.email, 120).trim();
  if (!_ph && !_em) return { ok: false, error: "A phone number or email is required." };
  const entry = {
    id: crypto.randomBytes(8).toString("hex"), t: Date.now(), kind, status: "new", ref,
    product: str(body.product, 80), name: str(body.name, 80),
    phone: str(body.phone || body.contact, 40), email: str(body.email, 120),
    coverage: str(body.coverage, 60), budget: str(body.budget, 60),
    purpose: str(body.purpose, 60), protect: str(body.protect, 120),
    when: str(body.when, 40), slot: str(body.slot, 30), method: str(body.method, 30),
    note: str(body.note, 400),
  };
  const k = str(body.k, 64);
  let linkName = "Main link", validK = null;
  if (k && /^[A-Za-z0-9_-]{16,64}$/.test(k) && agent.links[k]) { linkName = agent.links[k].name; validK = k; }
  else if (k) linkName = "Unknown link";
  entry.k = validK; entry.linkName = linkName; Object.assign(entry, w);
  appendLog(agent.quotes, entry, 300);
  const label = kind === "appointment" ? `Appointment request${entry.when ? " for " + entry.when : ""}` : `Quote request: ${entry.product || "general"}`;
  appendLog(agent.security, { t: Date.now(), ...w, event: `${label}${entry.name ? " — " + entry.name : ""}` }, 300);
  save();
  const ag = agencyOf(agent);
  const dev = getDeveloper();
  const emails = [...new Set([...(ag?.alertEmails || []), ...(dev.alertEmails || [])])];
  const sms = [...new Set([...(ag?.alertSms || []), ...(dev.alertSms || [])])];
  alertNewLead(agent, entry, { emails, sms }, originOf(req)); // fire-and-forget; branded HTML + dashboard link
  // Free app-like push notification to the agent's phone
  const who2 = entry.name ? " from " + entry.name : "";
  const bits2 = [entry.product, entry.coverage, entry.budget].filter(Boolean).join(" · ");
  // Push goes to the OWNER agent's devices (extra cards have no push subs of their
  // own) and links to THIS card's dashboard.
  const unread = (agent.quotes || []).filter((q) => q.status === "new").length;
  const pushPayload = {
    title: entry.kind === "appointment" ? "New appointment" + who2 : "New lead" + who2,
    body: bits2 || "Tap to view and respond.",
    url: `${originOf(req)}/a/${agent.slug}/admin?lead=${entry.id}`,
    tag: "lead",
    leadId: entry.id,
    badge: unread,
  };
  pushToAgent(owner, pushPayload).catch(() => {});       // web push (home-screen site)
  pushNativeToAgent(owner, pushPayload).catch(() => {}); // native push (installed app)
  return { ok: true };
}

async function handleRequestAccess(agent, body, req) {
  const w = who(req);
  const name = str(body.name, 80), k = str(body.k, 64);
  let linkName = "Main link", validK = null;
  if (k && /^[A-Za-z0-9_-]{16,64}$/.test(k) && agent.links[k]) { linkName = agent.links[k].name; validK = k; }
  else if (k) linkName = "Unknown link";
  appendLog(agent.requests, { id: crypto.randomBytes(8).toString("hex"), t: Date.now(), name, linkName, k: validK, status: "pending", ...w }, 300);
  save();
  return { ok: true };
}

// ====================================================================
// AGENT AUTH  (/a/:slug/api/auth/*)  — accounts are provisioned by the owner
// ====================================================================
const loginLocks = new Map();
async function handleAgentAuth(agent, action, method, body, req) {
  if (action === "status" && method === "GET") return { status: 200, data: { setup: true, inviteRequired: false, mustChange: !!agent.mustChange } };
  if (action === "me" && method === "GET") { const a = agentSession(req); return a && a.id === agent.id ? { status: 200, data: { ok: true, email: a.profile.email } } : { status: 401, data: { ok: false } }; }
  if (method !== "POST" || !sameOrigin(req)) return { status: 403, data: { error: "Not allowed" } };
  if (action === "logout") return { status: 200, data: { ok: true }, cookie: clearCookie };
  if (action === "invite") return { status: 200, data: { ok: true } }; // not used in team mode
  if (action === "setup") return { status: 409, data: { error: "Your account is managed by your team owner. Use Sign in." } };
  if (action === "forgot") return { status: 400, data: { error: "Ask your team owner to reset your password." } };

  if (action === "login") {
    const w = who(req);
    if (agentDenied(agent)) return { status: 403, data: { error: "Your access has been revoked. You can request to have it restored.", denied: true, slug: agent.slug } };
    const until0 = agentLocked(agent);
    if (until0) return { status: 423, data: lockedBody(until0, "agent") };
    const email = String(body.email || "").trim().toLowerCase();
    const pass = String(body.passcode || "");
    await new Promise((r) => setTimeout(r, 300));
    if (email === agent.profile.email && checkPass(pass, agent.passHash)) {
      agentLoginOk(agent.id);
      appendLog(agent.security, { t: Date.now(), ...w, event: "Signed in (" + email + ")" }, 300); save();
      return { status: 200, data: { ok: true, mustChange: !!agent.mustChange }, cookie: makeSessionCookie("agent", agent.id, !!body.remember) };
    }
    const lu = agentLoginFail(agent.id);
    appendLog(agent.security, { t: Date.now(), ...w, event: "Wrong passcode" }, 300); save();
    return lu ? { status: 423, data: lockedBody(lu, "agent") } : { status: 401, data: { error: "Email or passcode is incorrect." } };
  }
  return { status: 404, data: { error: "Not found" } };
}

// ====================================================================
// AGENT ADMIN  (/a/:slug/api/admin/*)  — the agent's own dashboard
// ====================================================================
const STATUSES = ["new", "chat", "quoted", "sold"];
function cleanDeals(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, 60).map((d) => ({
    id: str(d.id, 24) || crypto.randomBytes(6).toString("hex"),
    type: d.type === "sold" ? "sold" : "quoted",
    product: str(d.product, 80), carrier: str(d.carrier, 80),
    face: num(d.face), premium: num(d.premium), freq: d.freq === "year" ? "year" : "month",
    note: str(d.note, 300), date: Number(d.date) || Date.now(),
  }));
}
function cleanTags(arr) {
  const seen = new Set();
  return (Array.isArray(arr) ? arr : [])
    .map((t) => str(t, 28).trim()).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()))
    .slice(0, 12);
}
async function handleAdmin(agent, sub, method, body, req, owner = agent, isExtra = false) {
  const w = who(req);
  const S = () => normalizeSettings(agent.settings);

  // The person's full set of cards (their primary agent card + any extra cards),
  // for the dashboard switcher. Built from the OWNER so it is the same list no matter
  // which card's dashboard is open. activeCardSlug marks which one you're editing.
  const cardList = () => {
    const list = [{ slug: owner.slug, name: owner.profile.name || "My card", primary: true }];
    for (const c of getCardsForAgent(owner.id)) list.push({ slug: c.slug, name: c.profile.name || "Card", primary: false });
    return list;
  };

  if (sub === "state" && method === "GET") {
    const agc0 = agencyOf(agent);
    const agencyColor = (agc0 && agc0.brand && agc0.brand.accent) || "#d4af37";
    const ap = normalizeAppearance(agent.appearance);
    // Borrowed-license picker (E3) applies to real agents only; it is never offered on extra cards.
    const managers = isExtra ? [] : listAgents(agent.agencyId)
      .filter((a) => a.id !== agent.id && a.licensed !== false)
      .map((a) => ({ id: a.id, name: a.profile.name }));
    const cards = cardList();
    return { status: 200, data: { email: owner.profile.email, fields: FIELDS, stateNames: STATE_NAMES, profile: normalizeProfile(agent.profile), settings: S(), links: agent.links, mustChange: !!owner.mustChange, cardV2: agent.cardV2 === true, appearance: ap, individual: agent.individual === true, agencyColor, resolvedColors: resolveCardColors(agencyColor, ap, agent.individual === true), photo: agent.photoVer ? `/a/${agent.slug}/photo.jpg?v=${agent.photoVer}` : null, catalog: { products: DEFAULT_PRODUCTS, promises: DEFAULT_PROMISES }, plan: effectivePlan(agent), licensed: agent.licensed !== false, managerId: isExtra ? null : (agent.managerId || null), managers, isCard: isExtra, cards, activeCardSlug: agent.slug, maxCards: MAX_EXTRA_CARDS } };
  }

  // Create a new extra card for the CURRENT person (the owner). Available to every
  // agent, capped in the model at MAX_EXTRA_CARDS. Returns the new card's slug so the
  // dashboard can navigate straight to it.
  if (sub === "cards" && method === "POST") {
    try {
      const card = createCard(owner.id, { name: str(body.name, 80) });
      appendLog(owner.security, { t: Date.now(), ...w, event: `Created a new card: ${card.profile.name}` }, 300); save();
      return { status: 200, data: { ok: true, slug: card.slug, cards: cardList() } };
    } catch (e) { return { status: 400, data: { error: e.message } }; }
  }
  // Delete an extra card the person owns (its own slug). The primary card can't be deleted here.
  const cdm = sub.match(/^cards\/([a-z0-9-]+)$/i);
  if (cdm && method === "DELETE") {
    const target = getCardsForAgent(owner.id).find((c) => c.slug === cdm[1]);
    if (!target) return { status: 404, data: { error: "Card not found." } };
    try { fs.unlinkSync(path.join(PHOTOS, target.id + ".jpg")); } catch {}
    deleteCard(target.id);
    appendLog(owner.security, { t: Date.now(), ...w, event: `Deleted a card: ${target.profile.name}` }, 300); save();
    return { status: 200, data: { ok: true, cards: cardList() } };
  }

  if (sub === "profile" && method === "POST") {
    const next = normalizeProfile({ ...agent.profile, ...(body.profile || {}) });
    if (!next.name || !next.email || !next.phone) return { status: 400, data: { error: "Name, phone and email can't be blank." } };
    agent.profile = next; agent.cardVer = Date.now();
    appendLog(agent.security, { t: Date.now(), ...w, event: "Edited card details" }, 300); save();
    return { status: 200, data: { ok: true, profile: next } };
  }

  // Opt-in to (or out of) the redesigned card. The dashboard "Update" button posts here.
  if (sub === "design" && method === "POST") {
    const on = body.cardV2 !== false; // default to turning it on
    if (agent.cardV2 !== on) {
      agent.cardV2 = on; agent.cardVer = Date.now();
      appendLog(agent.security, { t: Date.now(), ...w, event: on ? "Switched to the new card" : "Reverted to the classic card" }, 300);
      save();
    }
    return { status: 200, data: { ok: true, cardV2: agent.cardV2 === true } };
  }

  // Save the agent's own card appearance (color-shade, style, shape, font, layout, element order/visibility).
  if (sub === "appearance" && method === "POST") {
    const incoming = body.appearance || {};
    // Agency agents cannot set a full-color override; keep whatever is stored (normally "").
    if (agent.individual !== true) { delete incoming.color; delete incoming.color2; }
    agent.appearance = normalizeAppearance({ ...normalizeAppearance(agent.appearance), ...incoming });
    agent.cardVer = Date.now();
    appendLog(agent.security, { t: Date.now(), ...w, event: "Updated card appearance" }, 300); save();
    const agc0 = agencyOf(agent);
    const agencyColor = (agc0 && agc0.brand && agc0.brand.accent) || "#d4af37";
    return { status: 200, data: { ok: true, appearance: agent.appearance, resolvedColors: resolveCardColors(agencyColor, agent.appearance, agent.individual === true) } };
  }

  // Set or clear the borrowed-license manager (E3). Only meaningful while this agent is unlicensed.
  // Validates server-side: the manager must be a licensed teammate in the SAME agency.
  if (sub === "manager" && method === "POST") {
    if (isExtra) return { status: 400, data: { error: "Borrowed license isn't available on extra cards." } };
    const mid = str(body.managerId, 32);
    if (mid) {
      const m = getAgent(mid);
      if (!m || m.agencyId !== agent.agencyId || m.id === agent.id || m.licensed === false) {
        return { status: 400, data: { error: "Pick a licensed teammate in your agency." } };
      }
    }
    try {
      updateAgent(agent.id, { managerId: mid || null });
    } catch (e) {
      return { status: 400, data: { error: "Could not save that manager." } };
    }
    appendLog(agent.security, { t: Date.now(), ...w, event: mid ? "Set borrowed-license manager" : "Cleared borrowed-license manager" }, 300); save();
    return { status: 200, data: { ok: true, managerId: agent.managerId || null } };
  }

  if (sub === "preview" && method === "POST") {
    const P = normalizeProfile(body.profile || {}); const fields = cleanFields(body.fields);
    const out = { name: P.name, title: P.title, brand: P.brand, f: { ...fields } };
    if (fields.phone) { out.phone = P.phone; out.phoneTel = P.phoneTel; }
    if (fields.email) out.email = P.email;
    if (fields.npn) out.npn = P.npn;
    if (!fields.npn) out.f.nipr = false;
    if (fields.states) out.states = statesFor(P.states, P.npn, P.name);
    if (fields.promise) out.promises = P.promises;
    if (fields.products) out.products = P.products;
    return { status: 200, data: out };
  }

  if (sub === "requests" && method === "GET") return { status: 200, data: { requests: agent.requests } };
  if (sub === "requests/clear" && method === "POST") { agent.requests = []; save(); return { status: 200, data: { ok: true } }; }
  if (sub === "requests/resolve" && method === "POST") {
    const r = agent.requests.find((x) => x.id === body.id);
    if (!r) return { status: 404, data: { error: "Request not found." } };
    const approve = body.action === "approve";
    r.status = approve ? "approved" : "denied"; r.resolvedAt = Date.now();
    if (approve && r.k && agent.links[r.k]) { agent.links[r.k].paused = false; appendLog(agent.security, { t: Date.now(), ...w, event: `Approved access for ${r.name || r.linkName}` }, 300); }
    else if (!approve) appendLog(agent.security, { t: Date.now(), ...w, event: `Denied access for ${r.name || r.linkName}` }, 300);
    save();
    return { status: 200, data: { ok: true, requests: agent.requests, links: agent.links } };
  }

  if (sub === "quotes" && method === "GET") return { status: 200, data: { quotes: agent.quotes } };
  if (sub === "quotes/clear" && method === "POST") { agent.quotes = []; save(); return { status: 200, data: { ok: true } }; }
  if (sub === "quotes/resolve" && method === "POST") {
    const q = agent.quotes.find((x) => x.id === body.id);
    if (q) { q.status = "done"; q.resolvedAt = Date.now(); save(); }
    return { status: 200, data: { ok: true, quotes: agent.quotes } };
  }

  if (sub === "activity" && method === "GET") return { status: 200, data: { visits: agent.visits.slice(0, 500), security: agent.security.slice(0, 200) } };
  if (sub === "activity/clear" && method === "POST") { agent.visits = []; save(); return { status: 200, data: { ok: true } }; }
  if (sub === "security/clear" && method === "POST") { agent.security = []; save(); return { status: 200, data: { ok: true } }; }

  if (sub === "settings" && method === "POST") {
    const s = S();
    for (const a of Object.keys(s.audiences)) if (body.audiences?.[a]) s.audiences[a].fields = cleanFields(body.audiences[a].fields);
    if (body.defaultAudience in s.audiences) s.defaultAudience = body.defaultAudience;
    if (typeof body.sendMessage === "string") s.sendMessage = body.sendMessage.trim().slice(0, 600) || DEFAULT_MESSAGE;
    if (typeof body.mainLimited === "boolean") { if (body.mainLimited !== s.mainLimited) appendLog(agent.security, { t: Date.now(), ...w, event: body.mainLimited ? "Paused the MAIN link" : "Restored the MAIN link" }, 300); s.mainLimited = body.mainLimited; }
    agent.settings = s; save();
    return { status: 200, data: { ok: true, settings: s } };
  }

  if (sub === "links" && method === "POST") {
    const name = str(body.name, 80);
    if (!name) return { status: 400, data: { error: "Enter who this link is for." } };
    const audience = ["prospect", "client", "custom"].includes(body.audience) ? body.audience : "client";
    const token = crypto.randomBytes(18).toString("base64url");
    agent.links[token] = {
      name, audience, fields: audience === "custom" ? cleanFields(body.fields) : null,
      active: true, paused: false, created: Date.now(), expires: null, views: 0, lastViewed: null, places: 0, seen: [],
      status: "new", statusAt: Date.now(), phone: str(body.phone, 40), notes: str(body.notes, 1000), deals: [],
      manual: !!body.manual,
      fromVisit: body.fromVisit ? { sig: str(body.fromVisit.sig, 200), place: str(body.fromVisit.place, 80), device: str(body.fromVisit.device, 80), t: Number(body.fromVisit.t) || null } : null,
    };
    save();
    return { status: 200, data: { ok: true, token, links: agent.links } };
  }

  const m = sub.match(/^links\/([A-Za-z0-9_-]{16,64})$/);
  if (m) {
    const l = agent.links[m[1]];
    if (!l) return { status: 404, data: { error: "Link not found." } };
    if (method === "DELETE") { delete agent.links[m[1]]; save(); return { status: 200, data: { ok: true, links: agent.links } }; }
    if (method === "PATCH") {
      if (typeof body.active === "boolean") l.active = body.active;
      const beforePaused = l.paused || l.audience === "limited";
      if (l.audience === "limited") l.audience = "client";
      if (["prospect", "client", "custom"].includes(body.audience)) l.audience = body.audience;
      if (body.fields) l.fields = cleanFields(body.fields);
      if (typeof body.name === "string" && body.name.trim()) l.name = body.name.trim().slice(0, 80);
      if (typeof body.paused === "boolean") l.paused = body.paused;
      if (body.resetPlaces) { l.seen = []; l.places = 0; }
      if (STATUSES.includes(body.status) && body.status !== l.status) { l.status = body.status; l.statusAt = Date.now(); }
      if (typeof body.phone === "string") l.phone = str(body.phone, 40);
      if (typeof body.notes === "string") l.notes = str(body.notes, 1000);
      if (Array.isArray(body.tags)) l.tags = cleanTags(body.tags);
      if (Array.isArray(body.deals)) {
        l.deals = cleanDeals(body.deals);
        // auto-tag: give the contact a tag for each product they've been quoted/sold (merged after any explicit tags)
        const autoTags = [...new Set(l.deals.map((d) => d.product).filter(Boolean))];
        if (autoTags.length) l.tags = cleanTags([...(l.tags || []), ...autoTags]);
      }
      if ("reminder" in body) {
        if (body.reminder && Number(body.reminder.due)) l.reminder = { due: Number(body.reminder.due), note: str(body.reminder.note, 160), done: false };
        else l.reminder = null;
      }
      if (typeof body.reminderDone === "boolean" && l.reminder) l.reminder.done = body.reminderDone;
      const afterPaused = !!l.paused;
      if (afterPaused !== beforePaused) appendLog(agent.security, { t: Date.now(), ...w, event: (afterPaused ? "Paused" : "Gave access back to") + ` ${l.name}` }, 300);
      save();
      return { status: 200, data: { ok: true, links: agent.links } };
    }
  }

  // Login-tied actions always operate on the OWNER agent (the account), never on an
  // extra card (which has no login of its own). For a primary card owner === agent.
  if (sub === "passcode" && method === "POST") {
    if (!checkPass(String(body.current || ""), owner.passHash)) return { status: 401, data: { error: "Current passcode is incorrect." } };
    const next = String(body.next || "");
    if (next.length < 6) return { status: 400, data: { error: "New passcode must be at least 6 characters." } };
    owner.passHash = hashPass(next); owner.mustChange = false; owner.sessionsValidAfter = Date.now(); owner.issuedPass = null; owner.curPass = encField(next);
    appendLog(owner.security, { t: Date.now(), ...w, event: "Passcode changed" }, 300); save();
    return { status: 200, data: { ok: true } };
  }
  // First-login: set the initial password. Allowed only while mustChange is true (session already authenticated).
  if (sub === "firstpass" && method === "POST") {
    if (!owner.mustChange) return { status: 409, data: { error: "Password already set." } };
    const next = String(body.next || "");
    if (next.length < 6) return { status: 400, data: { error: "Password must be at least 6 characters." } };
    owner.passHash = hashPass(next); owner.mustChange = false; owner.issuedPass = null; owner.curPass = encField(next);
    appendLog(owner.security, { t: Date.now(), ...w, event: "Set password (onboarding)" }, 300); save();
    return { status: 200, data: { ok: true } };
  }
  if (sub === "onboarded" && method === "POST") { owner.mustChange = false; save(); return { status: 200, data: { ok: true } }; }
  if (sub === "push-subscribe" && method === "POST") { addSubscription(owner, body.subscription); return { status: 200, data: { ok: true } }; }
  if (sub === "push-register-native" && method === "POST") { addNativeToken(owner, body.token); return { status: 200, data: { ok: true } }; }
  if (sub === "push-selftest" && method === "POST") {
    const diag = await pushNativeDiag(owner, { title: "Test notification", body: "If you see this, lead alerts are working.", url: `${originOf(req)}/a/${agent.slug}/admin`, tag: "lead" });
    return { status: 200, data: { ok: true, ...diag } };
  }
  if (sub === "photo" && method === "POST") {
    try {
      const m = String(body.image || "").match(/^data:image\/[a-z+]+;base64,([A-Za-z0-9+/=]+)$/);
      if (!m) return { status: 400, data: { error: "Please choose a JPG or PNG image." } };
      const raw = Buffer.from(m[1], "base64");
      if (raw.length > 12 * 1024 * 1024) return { status: 400, data: { error: "That image is too large (max ~12MB)." } };
      const sharp = (await import("sharp")).default;
      const out = await sharp(raw).rotate().resize(480, 480, { fit: "cover" }).jpeg({ quality: 82 }).toBuffer();
      fs.writeFileSync(path.join(PHOTOS, agent.id + ".jpg"), out);
      agent.photoVer = Date.now(); agent.cardVer = Date.now();
      appendLog(agent.security, { t: Date.now(), ...w, event: "Updated profile photo" }, 300); save();
      return { status: 200, data: { ok: true, photo: `/a/${agent.slug}/photo.jpg?v=${agent.photoVer}` } };
    } catch (e) { return { status: 400, data: { error: "Couldn't process that image. Try another." } }; }
  }
  if (sub === "photo/remove" && method === "POST") {
    try { fs.unlinkSync(path.join(PHOTOS, agent.id + ".jpg")); } catch {}
    agent.photoVer = 0; agent.cardVer = Date.now(); save();
    return { status: 200, data: { ok: true } };
  }
  if (sub === "signout-all" && method === "POST") { owner.sessionsValidAfter = Date.now(); save(); return { status: 200, data: { ok: true } }; }

  if (sub === "send-card" && method === "POST") {
    const to = String(body.to || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return { status: 400, data: { error: "Enter a valid email address." } };
    const w = who(req);
    const origin = originOf(req);
    const cardUrl = `${origin}/a/${agent.slug}/`;
    const ag = agencyOf(agent);
    const cc = ag && ag.ownerEmail ? [ag.ownerEmail] : []; // agency owner is CC'd for oversight
    const ok = await sendCardShare(agent, to, cardUrl, { origin, licensed: agent.licensed !== false, cc });
    if (!agent.sends) agent.sends = [];
    appendLog(agent.sends, { id: crypto.randomBytes(8).toString("hex"), t: Date.now(), to, name: str(body.name, 80), ok: !!ok, ...w }, 300);
    appendLog(agent.security, { t: Date.now(), ...w, event: `Emailed card to ${to}` }, 300);
    save();
    return ok ? { status: 200, data: { ok: true } } : { status: 502, data: { error: "Could not send right now. Your email setup may need attention." } };
  }

  return { status: 404, data: { error: "Not found" } };
}

// shared: build an agent patch from a request body
function agentPatch(body) {
  const patch = {};
  if (body.profile) patch.profile = body.profile;
  if (typeof body.carrier === "string") patch.carrier = body.carrier;
  if (typeof body.licensed === "boolean") patch.licensed = body.licensed;
  if (typeof body.active === "boolean") patch.active = body.active;
  if (typeof body.cardV2 === "boolean") patch.cardV2 = body.cardV2;
  if (typeof body.individual === "boolean") patch.individual = body.individual;
  if (typeof body.managerId === "string") patch.managerId = body.managerId; // borrowed license; validated in updateAgent
  if (body.appearance && typeof body.appearance === "object") patch.appearance = body.appearance;
  if (body.password) patch.password = String(body.password);
  if (body.unlock) patch.unlock = true;
  return patch;
}
// Delete an agent and, per Q4, the photo files of any extra cards that get
// cascade-deleted with them. deleteAgent removes the card records and returns their ids.
function removeAgentWithCardPhotos(agentId) {
  const cardIds = deleteAgent(agentId) || [];
  for (const cid of cardIds) { try { fs.unlinkSync(path.join(PHOTOS, cid + ".jpg")); } catch {} }
}
function agencyLeads(agencyId) {
  const leads = [];
  for (const id of agencyScopeIds(agencyId)) for (const a of listAgents(id)) {
    for (const q of a.quotes) leads.push({ ...q, agent: a.profile.name, agentSlug: a.slug, agentId: a.id });
    // Q3: fold in leads captured on this agent's EXTRA cards, attributed to the owning
    // agent (agentSlug stays the agent's). The card name is tagged for context. Extra
    // cards are never listed as their own row anywhere.
    for (const c of getCardsForAgent(a.id)) for (const q of c.quotes) leads.push({ ...q, agent: a.profile.name, agentSlug: a.slug, agentId: a.id, cardSlug: c.slug, cardName: c.profile.name });
  }
  leads.sort((x, y) => y.t - x.t);
  return leads.slice(0, 500);
}

// ====================================================================
// OWNER API  (/api/owner/*)  — scoped to the owner's own agency
// ====================================================================
const ownerLock = new Map();
async function handleOwner(sub, method, body, req) {
  if (sub === "me" && method === "GET") { const ag = ownerSession(req); if (!ag) return { status: 401, data: { ok: false } };
    const hasBilling = !!(billingOn() && ag.stripeCustomerId);
    const licensed = agencyLicensed(ag);
    // Land the owner on Billing only when payment needs attention: trial ended without
    // paying, or a later payment failed / the subscription lapsed (licence no longer active).
    // Healthy paying owners stay licensed and open on the normal dashboard. Meridian/comped
    // (no Stripe customer) are never sent to Billing.
    const openBilling = hasBilling && !licensed;
    return { status: 200, data: { ok: true, email: ag.ownerEmail, agency: ag.name, brand: ag.brand, mustChange: !!ag.ownerMustChange, licensed, daysLeft: licenseDaysLeft(ag), hasBilling, openBilling } };
  }
  if (method !== "GET" && !sameOrigin(req)) return { status: 403, data: { error: "Not allowed" } };

  if (sub === "login" && method === "POST") {
    const email = String(body.email || "").trim().toLowerCase();
    await new Promise((r) => setTimeout(r, 300));
    const ag = getAgencyByOwnerEmail(email);
    if (ag && ag.ownerPassHash) {
      const until0 = ownerLocked(ag);
      if (until0) return { status: 423, data: lockedBody(until0, "owner") };
      if (checkPass(String(body.passcode || ""), ag.ownerPassHash)) {
        ownerLoginOk(ag.id);
        return { status: 200, data: { ok: true, mustChange: !!ag.ownerMustChange }, cookie: makeSessionCookie("owner", ag.id, !!body.remember) };
      }
      const lu = ownerLoginFail(ag.id);
      return lu ? { status: 423, data: lockedBody(lu, "owner") } : { status: 401, data: { error: "Email or password is incorrect." } };
    }
    return { status: 401, data: { error: "Email or password is incorrect." } };
  }
  if (sub === "logout" && method === "POST") return { status: 200, data: { ok: true }, cookie: clearCookie };

  const ag = ownerSession(req);
  if (!ag) return { status: 401, data: { error: "Please sign in." } };

  // Parent owners see everything beneath them (one level: their agency + its child agencies).
  const scope = agencyScopeIds(ag.id);
  const inScope = (a) => a && scope.includes(a.agencyId);

  const licensed = agencyLicensed(ag);
  const license = { licensed, daysLeft: licenseDaysLeft(ag), licenseUntil: ag.licenseUntil || null, platform: platformBrand() };
  // When the lease has lapsed, the owner can sign in and look, but can't make
  // changes until the developer renews it — forces them back to the developer.
  const needsRenewal = () => ({ status: 403, data: { error: `Your ${platformBrand()} license needs to be renewed. Contact your platform administrator to continue.`, locked: true, license } });
  // Lock the owner's management actions (adding, editing, removing agents) when the lease has lapsed.
  if (!licensed && ((sub === "agents" && method === "POST") || (/^agents\/[a-z0-9]+$/i.test(sub) && method !== "GET"))) return needsRenewal();

  if (sub === "data" && method === "GET") {
    const children = childAgencies(ag.id);
    const agents = scope.flatMap((id) => listAgents(id)).map((a) => {
      const s = agentSummary(a);
      // Q3: roll this agent's extra-card leads AND views into their OWNER-view numbers,
      // attributed to the agent. Extra cards never appear as their own row here (they are
      // not in listAgents), so the roster count is unchanged — only this agent's totals grow.
      const extra = getCardsForAgent(a.id);
      if (extra.length) {
        s.extraCards = extra.length;
        for (const c of extra) {
          const cs = agentSummary(c); // a card has the same shape, so the same tallies apply
          s.newQuotes += cs.newQuotes; s.newRequests += cs.newRequests;
          s.views += cs.views; s.sold += cs.sold; s.soldAP += cs.soldAP; s.quotedAP += cs.quotedAP;
          s.unique += cs.unique; s.totalViews += cs.totalViews; s.totalQuotes += cs.totalQuotes; s.clients += cs.clients;
        }
      }
      if (a.agencyId !== ag.id) { const c = getAgency(a.agencyId); s.subAgency = c ? c.name : ""; }
      return s;
    });
    const totals = agents.reduce((t, a) => ({ agents: t.agents + 1, newQuotes: t.newQuotes + a.newQuotes, newRequests: t.newRequests + a.newRequests, views: t.views + a.views, sold: t.sold + a.sold, soldAP: t.soldAP + (a.soldAP || 0), unique: t.unique + (a.unique || 0) }), { agents: 0, newQuotes: 0, newRequests: 0, views: 0, sold: 0, soldAP: 0, unique: 0 });
    return { status: 200, data: { owner: { email: ag.ownerEmail, agency: ag.name, brand: ag.brand, mustChange: !!ag.ownerMustChange }, agents, totals, subAgencies: children.map((c) => ({ id: c.id, name: c.name })), stateNames: STATE_NAMES, platformBrand: platformBrand(), license } };
  }
  if (sub === "agents" && method === "POST") {
    try { const { agent, tempPassword } = createAgent(ag.id, body); const emailed = await emailAgentWelcome(agent, tempPassword, req); return { status: 200, data: { ok: true, agent: agentSummary(agent), slug: agent.slug, tempPassword, emailed } }; }
    catch (e) { return { status: 400, data: { error: e.message } }; }
  }
  const am = sub.match(/^agents\/([a-z0-9]+)$/i);
  if (am) {
    const a = getAgent(am[1]);
    if (!inScope(a)) return { status: 404, data: { error: "Agent not found." } };
    if (method === "PATCH") { try { const u = updateAgent(a.id, agentPatch(body)); return { status: 200, data: { ok: true, agent: agentSummary(u) } }; } catch (e) { return { status: 400, data: { error: e.message } }; } }
    if (method === "DELETE") { removeAgentWithCardPhotos(a.id); return { status: 200, data: { ok: true } }; }
  }
  const dm = sub.match(/^agent\/([a-z0-9]+)\/detail$/i);
  if (dm && method === "GET") {
    const a = getAgent(dm[1]); if (!inScope(a)) return { status: 404, data: { error: "Agent not found." } };
    return { status: 200, data: { profile: normalizeProfile(a.profile), slug: a.slug, active: a.active, links: a.links, quotes: a.quotes, requests: a.requests, visits: a.visits.slice(0, 200), security: a.security.slice(0, 100) } };
  }
  if (sub === "leads" && method === "GET") return { status: 200, data: { leads: agencyLeads(ag.id) } };
  if (sub === "passcode" && method === "POST") {
    if (!checkPass(String(body.current || ""), ag.ownerPassHash)) return { status: 401, data: { error: "Current password is incorrect." } };
    if (String(body.next || "").length < 8) return { status: 400, data: { error: "New password must be at least 8 characters." } };
    setOwnerPass(ag.id, String(body.next)); return { status: 200, data: { ok: true } };
  }
  if (sub === "billing-portal" && method === "POST") {
    if (!billingOn() || !ag.stripeCustomerId) return { status: 400, data: { error: "Billing isn't set up on this account." } };
    try {
      const { url } = await createBillingPortalSession({ customerId: ag.stripeCustomerId, returnUrl: `${originOf(req)}/owner` });
      return { status: 200, data: { ok: true, url } };
    } catch (e) {
      console.error("billing-portal error:", (e && e.message) || e);
      return { status: 502, data: { error: "Couldn't open the billing page. Please try again." } };
    }
  }
  return { status: 404, data: { error: "Not found" } };
}

// ====================================================================
// DEVELOPER API  (/api/dev/*)  — platform control over all agencies
// ====================================================================
const devLock = { n: 0, t: Date.now() };
async function handleDev(sub, method, body, req) {
  const dev = getDeveloper();
  if (sub === "me" && method === "GET") { return devSession(req) ? { status: 200, data: { ok: true, email: dev.email, name: dev.name, brand: dev.platformBrand, mustChange: !!dev.mustChange } } : { status: 401, data: { ok: false } }; }
  if (method !== "GET" && !sameOrigin(req)) return { status: 403, data: { error: "Not allowed" } };

  if (sub === "login" && method === "POST") {
    if (Date.now() - devLock.t > 15 * 60e3) { devLock.n = 0; devLock.t = Date.now(); }
    if (devLock.n >= 8) return { status: 429, data: { error: "Too many attempts. Try again later." } };
    await new Promise((r) => setTimeout(r, 300));
    if (String(body.email || "").trim().toLowerCase() === dev.email && checkPass(String(body.passcode || ""), dev.passHash)) {
      devLock.n = 0; return { status: 200, data: { ok: true, mustChange: !!dev.mustChange }, cookie: makeSessionCookie("dev", "dev") };
    }
    devLock.n++; return { status: 401, data: { error: "Email or password is incorrect." } };
  }
  if (sub === "logout" && method === "POST") return { status: 200, data: { ok: true }, cookie: clearCookie };

  if (!devSession(req)) return { status: 401, data: { error: "Please sign in." } };

  if (sub === "data" && method === "GET") {
    const agencies = listAgencies().map(agencySummary);
    const totals = agencies.reduce((t, a) => ({ agencies: t.agencies + 1, agents: t.agents + a.totals.agents, newQuotes: t.newQuotes + a.totals.newQuotes, views: t.views + a.totals.views, sold: t.sold + a.totals.sold }), { agencies: 0, agents: 0, newQuotes: 0, views: 0, sold: 0 });
    return { status: 200, data: { dev: { email: dev.email, name: dev.name, brand: dev.platformBrand, mustChange: !!dev.mustChange, alertEmails: dev.alertEmails || [], alertSms: dev.alertSms || [], compliance: dev.compliance || "" }, agencies, totals, stateNames: STATE_NAMES, frozen: isPlatformFrozen(), emailHealth: emailHealth() } };
  }
  if (sub === "alerts" && method === "POST") { const d = setDevAlerts(body.alertEmails, body.alertSms); return { status: 200, data: { ok: true, alertEmails: d.alertEmails, alertSms: d.alertSms } }; }
  if (sub === "freeze" && method === "POST") { const on = setPlatformFrozen(!!body.on); return { status: 200, data: { ok: true, frozen: on } }; }
  if (sub === "compliance" && method === "POST") { const c = setDevCompliance(body.text); return { status: 200, data: { ok: true, compliance: c } }; }
  if (sub === "test-alert" && method === "POST") {
    const st = emailStatus();
    const to = String(body.to || "").trim() || dev.email || process.env.OWNER_ALERT_EMAIL || null;
    const emailed = to ? await sendTestEmail(to) : false;
    const smsTo = process.env.OWNER_ALERT_SMS || null;
    const smsSent = (smsTo && smsTo.includes("@")) ? await sendEmail(smsTo, "Meridian: test", "Test alert. Your text alerts are working.") : false;
    const h = emailHealth();
    return { status: 200, data: { ok: true, status: st, to, emailed, smsTo, smsSent, error: emailed ? "" : (h.lastError || "no email provider configured") } };
  }
  // Per-agency + per-agent analytics for the Metrics tab
  if (sub === "metrics" && method === "GET") {
    const agencies = listAgencies().map((ag) => {
      const agents = listAgents(ag.id).map(agentSummary);
      const t = agents.reduce((s, a) => ({ agents: s.agents + 1, views: s.views + a.views, clicks: s.clicks + a.totalViews, unique: s.unique + a.unique, newQuotes: s.newQuotes + a.newQuotes, quotes: s.quotes + a.totalQuotes, sold: s.sold + a.sold, clients: s.clients + a.clients, producing: s.producing + (a.sold > 0 ? 1 : 0), engaged: s.engaged + (a.totalViews > 0 ? 1 : 0), active: s.active + ((a.active && !a.denied) ? 1 : 0) }), { agents: 0, views: 0, clicks: 0, unique: 0, newQuotes: 0, quotes: 0, sold: 0, clients: 0, producing: 0, engaged: 0, active: 0 });
      t.activeRatio = t.agents ? Math.round((t.engaged / t.agents) * 100) : 0;       // % of cards actually opened
      t.conversion = t.clicks ? Math.round((t.quotes / t.clicks) * 100) : 0;          // clicks that became a lead
      return { id: ag.id, name: ag.name, active: ag.active, licensed: agencyLicensed(ag), totals: t, agents };
    });
    const platform = agencies.reduce((s, a) => ({ agencies: s.agencies + 1, agents: s.agents + a.totals.agents, views: s.views + a.totals.views, clicks: s.clicks + a.totals.clicks, unique: s.unique + a.totals.unique, newQuotes: s.newQuotes + a.totals.newQuotes, quotes: s.quotes + a.totals.quotes, sold: s.sold + a.totals.sold, producing: s.producing + a.totals.producing, engaged: s.engaged + a.totals.engaged }), { agencies: 0, agents: 0, views: 0, clicks: 0, unique: 0, newQuotes: 0, quotes: 0, sold: 0, producing: 0, engaged: 0 });
    platform.activeRatio = platform.agents ? Math.round((platform.engaged / platform.agents) * 100) : 0;
    platform.conversion = platform.clicks ? Math.round((platform.quotes / platform.clicks) * 100) : 0;
    const linkClicks = {};
    for (const ag of agencies) for (const a of ag.agents) for (const [k, v] of Object.entries(a.clicks || {})) linkClicks[k] = (linkClicks[k] || 0) + v;
    return { status: 200, data: { platform, agencies, linkClicks } };
  }
  if (sub === "agencies" && method === "POST") {
    try { const { agency, ownerPassword } = createAgency(body); let emailed = false; if (ownerPassword && agency.ownerEmail) emailed = await emailOwnerWelcome(agency, agency.ownerEmail, ownerPassword, req); return { status: 200, data: { ok: true, agency: agencySummary(agency), ownerPassword, emailed } }; }
    catch (e) { return { status: 400, data: { error: e.message } }; }
  }
  const gm = sub.match(/^agencies\/([a-z0-9]+)$/i);
  if (gm) {
    if (!getAgency(gm[1])) return { status: 404, data: { error: "Agency not found." } };
    if (method === "PATCH") { try { const { agency, ownerPassword } = updateAgency(gm[1], body); let emailed = false; if (ownerPassword && agency.ownerEmail) emailed = await emailOwnerWelcome(agency, agency.ownerEmail, ownerPassword, req); return { status: 200, data: { ok: true, agency: agencySummary(agency), ownerPassword, emailed } }; } catch (e) { return { status: 400, data: { error: e.message } }; } }
    if (method === "DELETE") { deleteAgency(gm[1]); return { status: 200, data: { ok: true } }; }
  }
  // agents within a specific agency
  const al = sub.match(/^agencies\/([a-z0-9]+)\/agents$/i);
  if (al) {
    if (!getAgency(al[1])) return { status: 404, data: { error: "Agency not found." } };
    if (method === "GET") return { status: 200, data: { agents: listAgents(al[1]).map(agentSummary) } };
    if (method === "POST") { try { const { agent, tempPassword } = createAgent(al[1], body); const emailed = await emailAgentWelcome(agent, tempPassword, req); return { status: 200, data: { ok: true, agent: agentSummary(agent), slug: agent.slug, tempPassword, emailed } }; } catch (e) { return { status: 400, data: { error: e.message } }; } }
  }
  const am2 = sub.match(/^agents\/([a-z0-9]+)$/i);
  if (am2) {
    if (!getAgent(am2[1])) return { status: 404, data: { error: "Agent not found." } };
    if (method === "PATCH") { try { const u = updateAgent(am2[1], agentPatch(body)); return { status: 200, data: { ok: true, agent: agentSummary(u) } }; } catch (e) { return { status: 400, data: { error: e.message } }; } }
    if (method === "DELETE") { removeAgentWithCardPhotos(am2[1]); return { status: 200, data: { ok: true } }; }
  }
  // developer-only: resend the welcome email with the agent's current login
  const rw = sub.match(/^agents\/([a-z0-9]+)\/resend-welcome$/i);
  if (rw && method === "POST") {
    const a = getAgent(rw[1]); if (!a) return { status: 404, data: { error: "Agent not found." } };
    let pass = decField(a.curPass) || a.issuedPass;
    if (!pass) { pass = "Meridian-" + ["Oak", "Gold", "Ridge", "Vale", "Stone", "North"][crypto.randomInt(0, 6)] + "-" + crypto.randomInt(1000, 9999); a.passHash = hashPass(pass); a.mustChange = true; a.issuedPass = pass; a.curPass = encField(pass); save(); }
    const emailed = await emailAgentWelcome(a, pass, req);
    return { status: 200, data: { ok: true, emailed, email: a.profile.email } };
  }
  // developer-only: deny (revoke) an agent for fraud, or reinstate them
  const dnm = sub.match(/^agents\/([a-z0-9]+)\/(deny|reinstate)$/i);
  if (dnm && method === "POST") {
    if (!getAgent(dnm[1])) return { status: 404, data: { error: "Agent not found." } };
    const a = dnm[2] === "deny" ? denyAgent(dnm[1], body.reason) : reinstateAgent(dnm[1]);
    return { status: 200, data: { ok: true, agent: agentSummary(a) } };
  }
  // developer renews / extends / clears an agency's license lease
  const lm = sub.match(/^agencies\/([a-z0-9]+)\/license$/i);
  if (lm && method === "POST") {
    if (!getAgency(lm[1])) return { status: 404, data: { error: "Agency not found." } };
    try { const a = setAgencyLicense(lm[1], { days: Number(body.days) || 0, until: Number(body.until) || 0, clear: !!body.clear }); return { status: 200, data: { ok: true, agency: agencySummary(a) } }; }
    catch (e) { return { status: 400, data: { error: e.message } }; }
  }
  // account requests (public "request an account" submissions)
  if (sub === "requests" && method === "GET") return { status: 200, data: { requests: listAccountRequests() } };
  const rm = sub.match(/^requests\/([a-z0-9]+)$/i);
  if (rm && method === "POST") {
    const action = body.action === "approve" ? "approved" : (body.action === "decline" ? "declined" : "new");
    const r = setAccountRequestStatus(rm[1], action);
    if (!r) return { status: 404, data: { error: "Request not found." } };
    return { status: 200, data: { ok: true, request: r } };
  }
  // delete one test lead, or clear them all (cleanup after testing)
  if (sub === "leads/delete" && method === "POST") {
    const a = getAgentBySlug(body.slug); if (!a) return { status: 404, data: { error: "Agent not found." } };
    a.quotes = (a.quotes || []).filter((q) => q.id !== body.id); save();
    return { status: 200, data: { ok: true } };
  }
  if (sub === "leads/clear" && method === "POST") {
    let n = 0; for (const a of listAgents()) { n += (a.quotes || []).length; a.quotes = []; } save();
    return { status: 200, data: { ok: true, cleared: n } };
  }
  // platform-wide leads across every agency
  if (sub === "leads" && method === "GET") {
    const leads = [];
    for (const a of listAgents()) { const ag = getAgency(a.agencyId); for (const q of a.quotes) leads.push({ ...q, agent: a.profile.name, agency: ag ? ag.name : "—", agentSlug: a.slug }); }
    leads.sort((x, y) => y.t - x.t);
    return { status: 200, data: { leads: leads.slice(0, 800) } };
  }
  if (sub === "sends" && method === "GET") {
    const sends = [];
    for (const a of listAgents()) { const ag = getAgency(a.agencyId); for (const s of (a.sends || [])) sends.push({ ...s, agent: a.profile.name, agency: ag ? ag.name : "—", agentSlug: a.slug }); }
    sends.sort((x, y) => y.t - x.t);
    return { status: 200, data: { sends: sends.slice(0, 800) } };
  }
  if (sub === "passcode" && method === "POST") {
    if (!checkPass(String(body.current || ""), dev.passHash)) return { status: 401, data: { error: "Current password is incorrect." } };
    if (String(body.next || "").length < 8) return { status: 400, data: { error: "New password must be at least 8 characters." } };
    setDeveloperPass(String(body.next)); return { status: 200, data: { ok: true } };
  }
  return { status: 404, data: { error: "Not found" } };
}

// ====================================================================
// INGENIUM ONE — control hub (single operator, sits above every app)
// ====================================================================
function hubData() {
  const store = db();
  if (!store.hub || typeof store.hub !== "object") store.hub = {};
  if (!Array.isArray(store.hub.apps)) {
    store.hub.apps = [
      { id: "card", name: "Meridian OS", kind: "Digital business card", status: "live", approved: true, url: "/dev" },
      { id: "pulse", name: "Pulse", kind: "Content hub", status: "building", approved: false, url: "https://pulsehq.up.railway.app/v4" },
      { id: "scanner", name: "Notes Scanner", kind: "Handwriting to Brain", status: "planned", approved: false, url: "" },
    ];
    save();
  }
  if (!Array.isArray(store.hub.plans)) {
    store.hub.plans = [
      { id: "hub", area: "Hub", title: "Control hub, first cut", status: "done" },
      { id: "freeze", area: "Hub", title: "Per-app platform freeze", status: "done" },
      { id: "cardfields", area: "Card", title: "Office address and website fields", status: "done" },
      { id: "cardredesign", area: "Card", title: "Redesign: headshot, agency colors, Verify and Social buttons, Visit my office, QR", status: "done" },
      { id: "optin", area: "Card", title: "Opt-in rollout: agents switch to the new card themselves", status: "done" },
      { id: "dashtabs", area: "Card", title: "Dashboard tabs: Card, Customize, Resources, Leads, Stats, Settings", status: "done" },
      { id: "branding", area: "Branding", title: "Agency and agent branding: colors, shade, layout", status: "done" },
      { id: "stats", area: "Stats", title: "ROI on card views and a team and individual performance network", status: "done" },
      { id: "crm", area: "CRM", title: "Notes after meetings, reminders, auto-tag contacts, for teams", status: "done" },
      { id: "scanner", area: "Apps", title: "Notes scanner: handwriting to Brain entries (built separately)", status: "planned" },
      { id: "domain", area: "Launch", title: "New domain and white-label rollout", status: "planned" },
    ];
    save();
  }
  // One-time sync: mark the pieces shipped in Nov 2026 as done and record the new plan items.
  store.hub.mig = store.hub.mig || {};
  if (!store.hub.mig.plansNov2026) {
    const setDone = (id) => { const p = store.hub.plans.find((x) => x.id === id); if (p) p.status = "done"; };
    ["cardredesign", "branding", "stats", "crm"].forEach(setDone);
    const add = (plan) => { if (!store.hub.plans.some((x) => x.id === plan.id)) store.hub.plans.push(plan); };
    add({ id: "optin", area: "Card", title: "Opt-in rollout: agents switch to the new card themselves", status: "done" });
    add({ id: "dashtabs", area: "Card", title: "Dashboard tabs: Card, Customize, Resources, Leads, Stats, Settings", status: "done" });
    const scanner = store.hub.plans.find((x) => x.id === "scanner"); if (scanner) scanner.title = "Notes scanner: handwriting to Brain entries (built separately)";
    store.hub.mig.plansNov2026 = true;
    save();
  }
  if (!store.hub.mig.scannerBuilt) {
    const app = store.hub.apps.find((x) => x.id === "scanner");
    if (app) { app.url = "/scan"; if (app.status === "planned") app.status = "building"; }
    const plan = store.hub.plans.find((x) => x.id === "scanner");
    if (plan) { plan.title = "Notes scanner: handwriting to Brain entries"; if (plan.status === "planned") plan.status = "building"; }
    store.hub.mig.scannerBuilt = true;
    save();
  }
  if (!store.hub.mig.decipherBrand) {
    const app = store.hub.apps.find((x) => x.id === "scanner");
    if (app) { app.name = "Decipher"; app.kind = "Bad handwriting scanner"; app.icon = "/brand/decipher/icon-192.png"; }
    const card = store.hub.apps.find((x) => x.id === "card");
    if (card && !card.icon) card.icon = "/icon-192.png";
    const plan = store.hub.plans.find((x) => x.id === "scanner");
    if (plan) plan.title = "Decipher: handwriting to Brain entries";
    store.hub.mig.decipherBrand = true;
    save();
  }
  if (!store.hub.mig.decipherName2) {
    const app = store.hub.apps.find((x) => x.id === "scanner");
    if (app && app.name === "Decipher") app.name = "I.O. Decipher";
    const plan = store.hub.plans.find((x) => x.id === "scanner");
    if (plan) plan.title = "I.O. Decipher: handwriting to Brain entries";
    store.hub.mig.decipherName2 = true;
    save();
  }
  return store.hub;
}

// Nexus analytics: real numbers pulled from every agency, agent and extra card.
// Daily series for the last 90 days + revenue (platform MRR by plan) + leaderboards.
function nexusAnalytics() {
  const DAY = 864e5, DAYS = 90;
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime() - (DAYS - 1) * DAY;
  const days = Array.from({ length: DAYS }, (_, i) => ({ d: t0 + i * DAY, views: 0, leads: 0, sold: 0, ap: 0 }));
  const slot = (t) => { const i = Math.floor((Number(t) - t0) / DAY); return i >= 0 && i < DAYS ? days[i] : null; };
  const annual = (d) => (d.freq === "year" ? (+d.premium || 0) : (+d.premium || 0) * 12);
  const products = {}, statuses = {}, leads = [], agentsBoard = [];
  let soldAll = 0, apAll = 0, viewsAll = 0, leadsAll = 0;
  for (const ag of listAgencies()) {
    for (const a of listAgents(ag.id)) {
      const cards = [a, ...getCardsForAgent(a.id)];
      let aView = 0, aLead = 0, aSold = 0, aAP = 0;
      for (const c of cards) {
        for (const v of (c.visits || [])) { const s = slot(v.t); if (s) s.views++; aView++; }
        for (const q of (c.quotes || [])) {
          const s = slot(q.t); if (s) s.leads++; aLead++;
          const pr = q.product || "Other"; products[pr] = (products[pr] || 0) + 1;
          const st = q.status || "new"; statuses[st] = (statuses[st] || 0) + 1;
          leads.push({ id: q.id, t: q.t, name: q.name || "", phone: q.phone || "", email: q.email || "", product: q.product || "", coverage: q.coverage || "", budget: q.budget || "", note: q.note || "", status: st, kind: q.kind || "", linkName: q.linkName || "", agent: a.profile.name || "", agentId: a.id, agency: ag.name, card: c === a ? "" : (c.profile && c.profile.name) || "" });
        }
        for (const l of Object.values(c.links || {})) for (const d of (l.deals || [])) {
          if (d.type !== "sold") continue;
          const s = slot(d.date); const v = annual(d);
          if (s) { s.sold++; s.ap += v; }
          aSold++; aAP += v;
        }
      }
      viewsAll += aView; leadsAll += aLead; soldAll += aSold; apAll += aAP;
      agentsBoard.push({ id: a.id, name: a.profile.name || "Unnamed", agency: ag.name, views: aView, leads: aLead, sold: aSold, ap: Math.round(aAP) });
    }
  }
  // Platform subscription revenue (MRR) from paying self-serve agencies. Comped (no plan) agencies count as $0.
  const PRICE = { starter: 29, pro: 59, agency: 25 };
  const byPlan = { starter: { mrr: 0, agencies: 0, seats: 0 }, pro: { mrr: 0, agencies: 0, seats: 0 }, agency: { mrr: 0, agencies: 0, seats: 0 }, comped: { mrr: 0, agencies: 0, seats: 0 } };
  const accounts = [];
  for (const ag of listAgencies()) {
    const seats = listAgents(ag.id).length;
    const paying = !!ag.plan && !!ag.stripeCustomerId && agencyLicensed(ag);
    const plan = ag.plan ? normalizePlan(ag.plan) : "comped";
    let mrr = 0;
    if (paying) mrr = plan === "agency" ? 149 + PRICE.agency * seats : PRICE[plan] * Math.max(1, seats);
    const b = byPlan[ag.plan ? plan : "comped"]; b.agencies++; b.seats += seats; b.mrr += mrr;
    accounts.push({ id: ag.id, name: ag.name, plan, seats, mrr, licensed: agencyLicensed(ag), daysLeft: licenseDaysLeft(ag), createdAt: ag.createdAt || 0, trial: !!ag.plan && !paying });
  }
  const mrr = Object.values(byPlan).reduce((n, b) => n + b.mrr, 0);
  const scans = days.map((x) => ({ d: x.d, v: 0 }));
  try { for (const n of (listNotes().data.notes || [])) { const i = Math.floor((Number(n.createdAt) - t0) / DAY); if (i >= 0 && i < DAYS) scans[i].v++; } } catch {}
  leads.sort((x, y) => (y.t || 0) - (x.t || 0));
  agentsBoard.sort((x, y) => (y.ap - x.ap) || (y.leads - x.leads) || (y.views - x.views));
  return {
    days: days.map((x) => ({ ...x, ap: Math.round(x.ap) })),
    totals: { views: viewsAll, leads: leadsAll, sold: soldAll, ap: Math.round(apAll), mrr, arr: mrr * 12, conversion: viewsAll ? +(leadsAll / viewsAll * 100).toFixed(1) : 0, close: leadsAll ? +(soldAll / leadsAll * 100).toFixed(1) : 0 },
    byPlan, accounts, products, statuses, scans, leads: leads.slice(0, 500), board: agentsBoard.slice(0, 25),
  };
}

// ---------- Nexus extras: media, live chat, marketing calendar, reviews, settings ----------
// All of it lives in store.nexus (one place, easy to back up). Media files go to DATA_DIR/media.
const MEDIA_DIR = path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "media");
try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); } catch {}
const NX_DEFAULTS = {
  displayName: "", defaultRange: 30, defaultMetric: "views", refreshSec: 60, insights: true,
  chatEnabled: true, publicName: "Ingenium One", chatGreeting: "Hey! Ask me anything and I'll get back to you here.",
  chatAway: "Thanks, got it. I usually reply within a few hours.",
  reviewsEnabled: true, reviewBusinesses: ["Meridian Life Group", "Ingenium One", "Arcanum Supply"],
};
function nx() {
  const s = db(); s.nexus ||= {};
  const n = s.nexus;
  n.settings = { ...NX_DEFAULTS, ...(n.settings || {}) };
  n.media ||= []; n.chats ||= []; n.events ||= []; n.reviews ||= [];
  return n;
}
const nxId = (b = 6) => crypto.randomBytes(b).toString("hex");
const cleanStr = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
// tiny in-memory rate limiter for the public chat/review endpoints
const _nxHits = new Map();
function nxLimit(key, max, windowMs) {
  const now = Date.now(); const arr = (_nxHits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { _nxHits.set(key, arr); return false; }
  arr.push(now); _nxHits.set(key, arr);
  if (_nxHits.size > 5000) for (const [k, v] of _nxHits) if (!v.length || now - v[v.length - 1] > windowMs) _nxHits.delete(k);
  return true;
}
const chatPublic = (c) => ({ id: c.id, status: c.status, name: c.name, messages: c.messages.map((m) => ({ from: m.from, text: m.text, t: m.t })) });
const MEDIA_TYPES = /^(image\/(png|jpe?g|gif|webp|svg\+xml|heic)|video\/(mp4|quicktime|webm)|audio\/(mpeg|mp4|wav|x-m4a)|application\/pdf)$/;
function sendMediaFile(req, res, m) {
  const file = path.join(MEDIA_DIR, m.id);
  let st; try { st = fs.statSync(file); } catch { return res.writeHead(404).end(); }
  const type = m.type === "image/svg+xml" ? "text/plain" : m.type; // never run svg as a page
  const range = String(req.headers.range || "").match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? parseInt(range[1], 10) : st.size - parseInt(range[2], 10);
    let end = range[1] && range[2] ? parseInt(range[2], 10) : st.size - 1;
    if (!(start >= 0) || start >= st.size) return res.writeHead(416, { "content-range": `bytes */${st.size}` }).end();
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { "content-type": type, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${st.size}`, "accept-ranges": "bytes", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "content-length": st.size, "accept-ranges": "bytes", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff",
    "content-disposition": `inline; filename="${encodeURIComponent(m.name)}"` });
  fs.createReadStream(file).pipe(res);
}

// Developer-only API (signed in to Nexus)
async function handleNexus(sub, method, body, req) {
  if (!devSession(req)) return { status: 401, data: { error: "Developer sign-in required." } };
  if (method !== "GET" && !sameOrigin(req)) return { status: 403, data: { error: "Not allowed" } };
  const n = nx();
  if (sub === "state" && method === "GET") {
    return { status: 200, data: {
      settings: n.settings,
      media: n.media.map(({ key, ...m }) => ({ ...m, share: `/m/${m.id}/${key}` })),
      chats: n.chats, events: n.events, reviews: n.reviews,
    } };
  }
  if (sub === "settings" && method === "POST") {
    const s = body || {}; const cur = n.settings;
    if ("displayName" in s) cur.displayName = cleanStr(s.displayName, 40);
    if ([7, 30, 90].includes(Number(s.defaultRange))) cur.defaultRange = Number(s.defaultRange);
    if (["views", "leads", "sold", "ap"].includes(s.defaultMetric)) cur.defaultMetric = s.defaultMetric;
    if ([0, 30, 60, 300].includes(Number(s.refreshSec))) cur.refreshSec = Number(s.refreshSec);
    for (const k of ["insights", "chatEnabled", "reviewsEnabled"]) if (k in s) cur[k] = !!s[k];
    if ("publicName" in s) cur.publicName = cleanStr(s.publicName, 60) || NX_DEFAULTS.publicName;
    if ("chatGreeting" in s) cur.chatGreeting = cleanStr(s.chatGreeting, 300);
    if ("chatAway" in s) cur.chatAway = cleanStr(s.chatAway, 300);
    if (Array.isArray(s.reviewBusinesses)) cur.reviewBusinesses = s.reviewBusinesses.map((x) => cleanStr(x, 60)).filter(Boolean).slice(0, 12);
    save(); return { status: 200, data: { ok: true, settings: cur } };
  }
  // media (upload is handled in the router, it needs the raw body)
  if (sub === "media/update" && method === "POST") {
    const m = n.media.find((x) => x.id === body.id); if (!m) return { status: 404, data: { error: "Not found" } };
    if ("name" in body) m.name = cleanStr(body.name, 120) || m.name;
    if ("project" in body) m.project = cleanStr(body.project, 40);
    if ("note" in body) m.note = cleanStr(body.note, 500);
    if ("starred" in body) m.starred = !!body.starred;
    save(); const { key, ...rest } = m; return { status: 200, data: { ok: true, media: { ...rest, share: `/m/${m.id}/${key}` } } };
  }
  if (sub === "media/delete" && method === "POST") {
    const i = n.media.findIndex((x) => x.id === body.id); if (i < 0) return { status: 404, data: { error: "Not found" } };
    const [m] = n.media.splice(i, 1); try { fs.unlinkSync(path.join(MEDIA_DIR, m.id)); } catch {}
    save(); return { status: 200, data: { ok: true } };
  }
  // live chat
  const chat = () => n.chats.find((c) => c.id === body.id);
  if (sub === "chat/reply" && method === "POST") {
    const c = chat(); if (!c) return { status: 404, data: { error: "Chat not found" } };
    const text = cleanStr(body.text, 2000); if (!text) return { status: 400, data: { error: "Type a message" } };
    c.messages.push({ id: nxId(4), from: "me", text, t: Date.now() }); c.updatedAt = Date.now(); c.unread = 0; c.status = "open";
    save(); return { status: 200, data: { ok: true, chat: c } };
  }
  if (sub === "chat/read" && method === "POST") { const c = chat(); if (c) { c.unread = 0; save(); } return { status: 200, data: { ok: true } }; }
  if (sub === "chat/status" && method === "POST") {
    const c = chat(); if (!c) return { status: 404, data: { error: "Chat not found" } };
    c.status = body.status === "closed" ? "closed" : "open"; if (body.label !== undefined) c.label = cleanStr(body.label, 40);
    save(); return { status: 200, data: { ok: true, chat: c } };
  }
  if (sub === "chat/delete" && method === "POST") { n.chats = n.chats.filter((c) => c.id !== body.id); save(); return { status: 200, data: { ok: true } }; }
  // marketing calendar
  if (sub === "event/save" && method === "POST") {
    const e = body || {}; const date = String(e.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { status: 400, data: { error: "Pick a date" } };
    const clean = {
      title: cleanStr(e.title, 120) || "Untitled", date, time: /^\d{2}:\d{2}$/.test(e.time || "") ? e.time : "",
      kind: ["post", "campaign", "email", "promo", "event", "other"].includes(e.kind) ? e.kind : "post",
      channel: cleanStr(e.channel, 40), project: cleanStr(e.project, 40), notes: cleanStr(e.notes, 1000),
      status: ["planned", "ready", "done", "skipped"].includes(e.status) ? e.status : "planned",
    };
    let ev = e.id && n.events.find((x) => x.id === e.id);
    if (ev) Object.assign(ev, clean, { updatedAt: Date.now() });
    else { ev = { id: nxId(5), ...clean, createdAt: Date.now() }; n.events.push(ev); }
    n.events = n.events.slice(-2000); save(); return { status: 200, data: { ok: true, event: ev } };
  }
  if (sub === "event/delete" && method === "POST") { n.events = n.events.filter((x) => x.id !== body.id); save(); return { status: 200, data: { ok: true } }; }
  // reviews and testimonials
  if (sub === "review/save" && method === "POST") {
    const r = body || {}; let rv = r.id && n.reviews.find((x) => x.id === r.id);
    const fields = {};
    if ("name" in r || !rv) fields.name = cleanStr(r.name, 80) || "Anonymous";
    if ("text" in r || !rv) fields.text = cleanStr(r.text, 3000);
    if ("rating" in r || !rv) fields.rating = Math.min(5, Math.max(1, Math.round(Number(r.rating) || 5)));
    if ("business" in r || !rv) fields.business = cleanStr(r.business, 60);
    if ("source" in r || !rv) fields.source = cleanStr(r.source, 40) || "Added by you";
    if ("status" in r) fields.status = ["pending", "approved", "hidden"].includes(r.status) ? r.status : "pending";
    if ("featured" in r) fields.featured = !!r.featured;
    if (rv) Object.assign(rv, fields); else { rv = { id: nxId(5), status: "approved", featured: false, consent: true, t: Date.now(), ...fields }; n.reviews.unshift(rv); }
    if (rv.featured && rv.status !== "approved") rv.featured = false;
    save(); return { status: 200, data: { ok: true, review: rv } };
  }
  if (sub === "review/delete" && method === "POST") { n.reviews = n.reviews.filter((x) => x.id !== body.id); save(); return { status: 200, data: { ok: true } }; }
  return { status: 404, data: { error: "Unknown" } };
}

// Public API: the /talk chat page and the /review form. No sign-in, rate limited.
async function handlePublicNexus(p, method, body, req, res) {
  const n = nx(); const ip = _clientIp(req);
  if (p === "/api/public/info" && method === "GET") {
    return sendJSON(res, 200, { name: n.settings.publicName, chat: n.settings.chatEnabled, greeting: n.settings.chatGreeting, reviews: n.settings.reviewsEnabled, businesses: n.settings.reviewBusinesses });
  }
  if (p === "/api/public/chat/start" && method === "POST") {
    if (!n.settings.chatEnabled) return sendJSON(res, 403, { error: "Chat is off right now." });
    if (body.hp) return sendJSON(res, 200, { ok: true, id: "x", token: "x" });
    if (!nxLimit("start:" + ip, 5, 3600e3)) return sendJSON(res, 429, { error: "Too many chats. Try again later." });
    const text = cleanStr(body.text, 2000); const name = cleanStr(body.name, 60);
    if (!name || !text) return sendJSON(res, 400, { error: "Add your name and a message." });
    const c = { id: nxId(6), token: nxId(16), name, contact: cleanStr(body.contact, 120), status: "open", unread: 1, label: "",
      page: cleanStr(body.page, 200), createdAt: Date.now(), updatedAt: Date.now(),
      messages: [{ id: nxId(4), from: "them", text, t: Date.now() }, { id: nxId(4), from: "auto", text: n.settings.chatAway, t: Date.now() + 1 }] };
    n.chats.unshift(c); n.chats = n.chats.slice(0, 500); save();
    return sendJSON(res, 200, { ok: true, id: c.id, token: c.token, chat: chatPublic(c) });
  }
  const cm = p.match(/^\/api\/public\/chat\/([a-f0-9]{12})(\/send)?$/);
  if (cm) {
    const c = n.chats.find((x) => x.id === cm[1]);
    const tok = String(body.token || new URL(req.url, "http://x").searchParams.get("token") || "");
    if (!c || !tok || tok.length !== c.token.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(c.token))) return sendJSON(res, 404, { error: "Chat not found" });
    if (!cm[2] && method === "GET") return sendJSON(res, 200, chatPublic(c));
    if (cm[2] && method === "POST") {
      if (!nxLimit("msg:" + ip, 30, 600e3)) return sendJSON(res, 429, { error: "Slow down a little." });
      const text = cleanStr(body.text, 2000); if (!text) return sendJSON(res, 400, { error: "Type a message" });
      c.messages.push({ id: nxId(4), from: "them", text, t: Date.now() }); c.messages = c.messages.slice(-400);
      c.unread = (c.unread || 0) + 1; c.status = "open"; c.updatedAt = Date.now(); save();
      return sendJSON(res, 200, chatPublic(c));
    }
  }
  if (p === "/api/public/review" && method === "POST") {
    if (!n.settings.reviewsEnabled) return sendJSON(res, 403, { error: "Reviews are closed right now." });
    if (body.hp) return sendJSON(res, 200, { ok: true });
    if (!nxLimit("review:" + ip, 3, 3600e3)) return sendJSON(res, 429, { error: "Thanks, we already got your review." });
    const text = cleanStr(body.text, 3000); const name = cleanStr(body.name, 80);
    if (!name || text.length < 3) return sendJSON(res, 400, { error: "Add your name and a few words." });
    const business = n.settings.reviewBusinesses.includes(body.business) ? body.business : "";
    n.reviews.unshift({ id: nxId(5), name, text, rating: Math.min(5, Math.max(1, Math.round(Number(body.rating) || 5))), business,
      source: "Review form", consent: !!body.consent, status: "pending", featured: false, t: Date.now() });
    n.reviews = n.reviews.slice(0, 2000); save();
    return sendJSON(res, 200, { ok: true });
  }
  if (p === "/api/public/reviews" && method === "GET") {
    const list = n.reviews.filter((r) => r.status === "approved" && r.featured && r.consent !== false)
      .map((r) => ({ name: r.name, text: r.text, rating: r.rating, business: r.business, t: r.t }));
    return sendJSON(res, 200, { reviews: list });
  }
  return sendJSON(res, 404, { error: "Not found" });
}

async function handleHub(sub, method, body, req) {
  if (!devSession(req)) return { status: 401, data: { error: "Please sign in." } };
  if (method !== "GET" && !sameOrigin(req)) return { status: 403, data: { error: "Not allowed" } };
  const hub = hubData();
  const dev = getDeveloper();

  if (sub === "" && method === "GET") {
    const apps = hub.apps.map((a) => ({ ...a, frozen: a.id === "card" ? isPlatformFrozen() : !!a.frozen }));
    const roster = [];
    for (const ag of listAgencies()) {
      const licensedAgency = agencyLicensed(ag);
      for (const a of listAgents(ag.id)) {
        const s = agentSummary(a);
        const flags = [];
        if (s.incomplete) flags.push("Compliance lapse");
        if (!s.licensed || !licensedAgency) flags.push("License expired or missing");
        roster.push({
          id: s.id, name: s.name, title: s.title, agency: ag.name, agencyId: ag.id,
          active: s.active && !s.denied, denied: s.denied, deniedReason: s.deniedReason,
          lastActive: s.lastActive, lastOpenedAt: s.lastOpenedAt, licensed: s.licensed, flags,
        });
      }
    }
    roster.sort((x, y) => (y.lastActive || 0) - (x.lastActive || 0));
    const totals = {
      agencies: listAgencies().length, agents: roster.length,
      flagged: roster.filter((r) => r.flags.length).length,
      inactive: roster.filter((r) => !r.active).length,
    };
    return { status: 200, data: { brand: "Ingenium One", dev: { name: dev.name, email: dev.email }, apps, roster, totals, frozen: isPlatformFrozen(), plans: hub.plans || [] } };
  }

  if (sub === "analytics" && method === "GET") return { status: 200, data: nexusAnalytics() };

  if (sub === "lead-status" && method === "POST") {
    const st = String(body.status || "");
    if (!STATUSES.includes(st)) return { status: 400, data: { error: "Bad status" } };
    for (const a of listAgents()) {
      const pools = [a.quotes || [], ...getCardsForAgent(a.id).map((c) => c.quotes || [])];
      for (const pool of pools) {
        const q = pool.find((x) => x.id === String(body.id || ""));
        if (q) { q.status = st; save(); return { status: 200, data: { ok: true, id: q.id, status: st } }; }
      }
    }
    return { status: 404, data: { error: "Lead not found" } };
  }

  if (sub === "plan" && method === "POST") {
    const pl = (hub.plans || []).find((x) => x.id === String(body.id || ""));
    if (!pl) return { status: 404, data: { error: "Plan not found" } };
    if (body.status && ["planned", "building", "done"].includes(body.status)) { pl.status = body.status; save(); }
    return { status: 200, data: { ok: true, plan: pl } };
  }

  if (sub === "app" && method === "POST") {
    const a = hub.apps.find((x) => x.id === String(body.id || ""));
    if (!a) return { status: 404, data: { error: "App not found" } };
    if (typeof body.approved === "boolean") a.approved = body.approved;
    if (body.status && ["planned", "building", "live", "paused"].includes(body.status)) a.status = body.status;
    save();
    return { status: 200, data: { ok: true, app: a } };
  }

  if (sub === "agent-action" && method === "POST") {
    const id = String(body.id || "");
    if (!getAgent(id)) return { status: 404, data: { error: "Person not found" } };
    if (body.action === "lock") { const a = denyAgent(id, String(body.reason || "").slice(0, 200) || "Locked from Ingenium One"); return { status: 200, data: { ok: true, id, denied: !!a.denied } }; }
    if (body.action === "unlock") { const a = reinstateAgent(id); return { status: 200, data: { ok: true, id, denied: !!a.denied } }; }
    return { status: 400, data: { error: "Unknown action" } };
  }

  // per-app freeze: the card maps to the real platform freeze; other apps store their own flag
  if (sub === "app-freeze" && method === "POST") {
    const a = hub.apps.find((x) => x.id === String(body.id || ""));
    if (!a) return { status: 404, data: { error: "App not found" } };
    const on = !!body.on;
    if (a.id === "card") { setPlatformFrozen(on); }
    else { a.frozen = on; save(); }
    return { status: 200, data: { ok: true, id: a.id, frozen: a.id === "card" ? isPlatformFrozen() : !!a.frozen } };
  }
  if (sub === "freeze" && method === "POST") { const on = setPlatformFrozen(!!body.on); return { status: 200, data: { ok: true, frozen: on } }; }

  return { status: 404, data: { error: "Not found" } };
}

// ====================================================================
// PAGE RENDERING
// ====================================================================
const esc = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Home-screen / browser icons per brand. Meridian Life Group keeps its M-with-cross
// crest; every other card and dashboard uses the Ingenium One charged-O logo.
function brandIconHead(agent) {
  const ag = getAgency(agent.agencyId);
  const isMeridian = ag && ag.slug === "meridian";
  if (isMeridian) {
    return `<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">`;
  }
  return `<link rel="icon" type="image/svg+xml" href="/io-favicon.svg">
<link rel="apple-touch-icon" href="/io-icon-192.png">
<link rel="manifest" href="/io.webmanifest">`;
}

function renderCardPage(agent, req) {
  let html = fs.readFileSync(path.join(PUB, "index.html"), "utf8");
  const P = normalizeProfile(agent.profile);
  const host = req.headers.host;
  const proto = (req.headers["x-forwarded-proto"] || "https").split(",")[0];
  const base = `${proto}://${host}/a/${agent.slug}`;
  const title = `${P.name || P.brand} · ${P.title}`;
  const desc = `${P.name}${P.brand ? ", " + P.brand : ""}. Tap to verify my license, then call, text, or email.`;
  const linkK = (() => { try { return new URL(req.url, "http://h").searchParams.get("k"); } catch { return null; } })();
  const img = `${base}/card.png?v=${agent.cardVer || 1}${linkK && /^[A-Za-z0-9_-]{16,64}$/.test(linkK) ? "&k=" + encodeURIComponent(linkK) : ""}`;
  const tags = {
    "%%AB%%": `/a/${agent.slug}`,
    "%%TITLE%%": esc(title),
    "%%DESC%%": esc(desc),
    "%%OGIMG%%": esc(img),
    "%%OGURL%%": esc(base),
    "%%APPTITLE%%": esc(P.brand || "Meridian"),
    "%%ICONHEAD%%": brandIconHead(agent),
  };
  for (const [k, v] of Object.entries(tags)) html = html.replaceAll(k, v);
  // Co-branding: subtle "Powered by Meridian OS" on every agency card.
  const powered = `<div style="width:100%;text-align:center;padding:18px 0 4px;font:600 11px/1 Inter,system-ui,sans-serif;letter-spacing:2.5px;color:#8f7426;opacity:.75">POWERED BY ${esc(platformBrand().toUpperCase())}</div>`;
  // Keep it inside the centered card column (body is a flex row — a sibling would float off to the side).
  html = html.replace("</main>", powered + "</main>");
  return html;
}
function renderAdminPage(agent) {
  let html = fs.readFileSync(path.join(PUB, "admin.html"), "utf8");
  const ag = getAgency(agent.agencyId);
  const appTitle = (ag && ag.slug === "meridian") ? "Meridian" : (agent.profile.brand || "Ingenium One");
  return html
    .replaceAll("%%AB%%", `/a/${agent.slug}`)
    .replaceAll("%%AGENTNAME%%", esc(agent.profile.name || "Agent"))
    .replaceAll("%%ICONHEAD%%", brandIconHead(agent))
    .replaceAll("%%APPTITLE%%", esc(appTitle));
}

// Which fields the preview image should show, based on the link (?k=) it belongs to.
// Main/new link -> default audience (new prospects, NPN hidden); a client link -> client audience (NPN shown).
function previewFields(agent, k) {
  const settings = normalizeSettings(agent.settings);
  if (k && /^[A-Za-z0-9_-]{16,64}$/.test(k) && agent.links && agent.links[k] && agent.links[k].active) {
    const link = agent.links[k];
    if (link.paused || link.audience === "limited") return settings.audiences.prospect?.fields || {};
    return (link.audience === "custom" ? link.fields : settings.audiences[link.audience]?.fields) || {};
  }
  return settings.audiences[settings.defaultAudience]?.fields || settings.audiences.prospect?.fields || {};
}

// per-agent preview image cache (busts when agent.cardVer changes)
const ogCache = new Map();
async function serveCardImage(agent, res, req) {
  const k = (() => { try { return new URL(req.url, "http://h").searchParams.get("k"); } catch { return null; } })();
  const fields = previewFields(agent, k);
  const key = agent.id + ":" + agent.cardVer + ":" + (fields.npn ? 1 : 0) + (fields.phone ? 1 : 0) + (fields.email ? 1 : 0);
  const licensed = agent.licensed !== false;
  const key2 = key + ":" + (licensed ? 1 : 0);
  let buf = ogCache.get(key2);
  if (!buf) {
    const prof = normalizeProfile(agent.profile);
    prof.title = displayTitle(prof, licensed); // licensed keeps title; unlicensed becomes "... in Training"
    // Only show what this link's audience allows.
    if (!fields.npn) prof.npn = "";
    if (!fields.phone) prof.phone = "";
    if (!fields.email) prof.email = "";
    buf = await cardPNG(prof, { licensed }); ogCache.set(key2, buf); if (ogCache.size > 200) ogCache.delete(ogCache.keys().next().value);
  }
  res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=86400" }).end(buf);
}

// ====================================================================
// ROUTER
// ====================================================================
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    const method = req.method;

    // static assets at root
    if (p === "/favicon.ico") return serveStatic(res, path.join(PUB, "favicon.ico"));
    if (["/logo.svg", "/logo.png", "/logo-dark.png", "/apple-touch-icon.png", "/favicon-32.png", "/icon-192.png", "/icon-512.png", "/brain-logo.svg", "/brain-favicon-32.png", "/brain-apple-touch-icon.png", "/brain-icon-192.png", "/brain-icon-512.png", "/io-icon-192.png", "/io-icon-512.png", "/io-favicon.svg", "/io-nav.png"].includes(p)) return serveStatic(res, path.join(PUB, p.slice(1)));
    const bm = p.match(/^\/brand\/([a-z0-9-]+)\/([a-z0-9-]+\.(?:png|svg))$/);
    if (bm) return serveStatic(res, path.join(PUB, "brand", bm[1], bm[2]));
    if (p === "/statesmap.js") return serveStatic(res, path.join(PUB, "statesmap.js"), "no-cache");
    if (p === "/brain.webmanifest") return serveStatic(res, path.join(PUB, "brain.webmanifest"), "no-cache");
    if (p === "/manifest.webmanifest" || p === "/admin.webmanifest") return serveStatic(res, path.join(PUB, "manifest.webmanifest"), "no-cache");
    if (p === "/io.webmanifest") return serveStatic(res, path.join(PUB, "io.webmanifest"), "no-cache");
    if (p === "/sw.js") { try { const buf = fs.readFileSync(path.join(PUB, "sw.js")); return res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-cache", "service-worker-allowed": "/" }).end(buf); } catch { return res.writeHead(404).end(); } }
    if (p === "/api/push/vapid" && method === "GET") return sendJSON(res, 200, { key: await vapidPublicKey() });
    if (p === "/health") return sendJSON(res, 200, { ok: true });
    if (p === "/api/version") return sendJSON(res, 200, { v: BUILD });

    // ---- Stripe webhook (RAW body, matched BEFORE any JSON parsing) ----
    // Stripe signs the exact bytes it sends, so this route reads the raw request
    // itself (never readBody, which re-parses to JSON) and verifies the signature
    // before trusting anything. Bad/absent/tampered signature -> 400; valid -> 200.
    // GitHub push webhook: closes Nexus tasks named in commit messages ("Done T4F2A").
    if (p === "/api/nexus/github" && method === "POST") {
      let raw; try { raw = await readRawBody(req, 5e6); } catch { return sendJSON(res, 413, { error: "Too large" }); }
      const sig = String(req.headers["x-hub-signature-256"] || "");
      const want = "sha256=" + crypto.createHmac("sha256", githubHookSecret()).update(raw).digest("hex");
      if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return sendJSON(res, 401, { error: "Bad signature" });
      const ev = String(req.headers["x-github-event"] || "");
      if (ev === "ping") return sendJSON(res, 200, { ok: true, pong: true });
      if (ev !== "push") return sendJSON(res, 200, { ok: true, ignored: ev });
      let body; try { body = JSON.parse(raw.toString("utf8")); } catch { return sendJSON(res, 400, { error: "Bad JSON" }); }
      const repo = (body.repository && body.repository.name) || "";
      const commits = (Array.isArray(body.commits) ? body.commits : []).map((c) => ({ sha: c.id, message: c.message }));
      const closed = autoCloseFromCommits(commits, repo);
      return sendJSON(res, 200, { ok: true, closed: closed.map((c) => c.code) });
    }
    if (p === "/api/stripe/webhook" && method === "POST") {
      return handleStripeWebhook(req, res);
    }

    // ---- Unified "three-in-one" front door ----
    // One login for everyone; routes each person to their own dashboard by role.
    if (p === "/api/whoami" && method === "GET") {
      const s = session(req);
      if (s && s.r === "dev" && devSession(req)) return sendJSON(res, 200, { role: "dev", url: "/dev" });
      if (s && s.r === "owner") { const ag = ownerSession(req); if (ag) return sendJSON(res, 200, { role: "owner", url: "/owner" }); }
      if (s && s.r === "agent") { const a = agentSession(req); if (a) return sendJSON(res, 200, { role: "agent", url: "/a/" + a.slug + "/admin" }); }
      return sendJSON(res, 200, { role: null });
    }
    // Self-serve signup: creates a BRAND-NEW agency on a free trial via the
    // same createAgency path the dev console uses. It never reads or changes an
    // existing agency, agent, or card, so it can't affect anyone already live.
    if (p === "/api/signup" && method === "POST") {
      if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
      if (isPlatformFrozen()) return sendJSON(res, 503, { error: "Signups are paused right now. Please check back shortly." });
      const body = await readBody(req);
      const name = String(body.company || body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const plan = normalizePlan(body.plan);
      await new Promise((r) => setTimeout(r, 300));
      if (!name) return sendJSON(res, 400, { error: "Enter your company or agency name." });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendJSON(res, 400, { error: "Enter a valid work email." });
      if (signupThrottled(req)) return sendJSON(res, 429, { error: "Too many signups from here. Please try again in a bit." });
      // If this email already has any account, send them to log in — never overwrite.
      const dev0 = getDeveloper();
      if ((dev0 && email === dev0.email) || getAgencyByOwnerEmail(email)) return sendJSON(res, 409, { error: "That email already has an account. Please log in instead.", login: true });
      try {
        const { agency, ownerPassword } = createAgency({ name, ownerEmail: email, plan, signupSource: "signup" });
        setAgencyLicense(agency.id, { until: Date.now() + TRIAL_DAYS * 86400000 }); // 7-day public trial
        signupRecord(req);
        try { await emailOwnerWelcome(agency, email, ownerPassword, req); } catch (_) {}
        // Lowkey heads-up to the platform owner that a new signup happened. Fire-and-forget
        // so it never slows down or breaks the signup itself.
        try {
          const alertTo = process.env.PLATFORM_ALERT_EMAIL || process.env.DEV_EMAIL || "mathewadvisement@gmail.com";
          const planLabel = plan ? (String(plan).charAt(0).toUpperCase() + String(plan).slice(1)) : "unknown";
          const seats = (plan === "agency") ? `\nAgents chosen: ${Math.max(1, Math.min(50, parseInt(body.agents, 10) || 1))}` : "";
          sendEmail(
            alertTo,
            `New signup: ${name} (${planLabel})`,
            `New signup just came through on ${platformBrand()}.\n\nCompany: ${name}\nEmail: ${email}\nPlan: ${planLabel}${seats}\n\nThey are starting the 7-day trial. Nothing to do; just a heads-up.`
          ).catch(() => {});
        } catch (_) {}
        ownerLoginOk(agency.id);
        // Billing-on only: send the new owner to Stripe Checkout (7-day trial, card
        // up front) and store the Stripe customer id so webhooks can find them. The
        // 7-day setAgencyLicense above still stands, so the trial works even before
        // the first webhook arrives. If billing is off, or Stripe errors, dest stays
        // "/owner" and this is byte-for-byte the pre-billing behavior.
        let dest = "/owner";
        if (billingOn()) {
          try {
            // Agency: charge for the number of agents they chose at signup (1..50). Other plans ignore this.
            const askedSeats = Math.max(1, Math.min(50, parseInt(body.agents, 10) || 1));
            const { url, customerId, subscriptionId } = await createCheckoutForSignup({ agency, plan, email, agentCount: askedSeats, origin: originOf(req) });
            if (customerId) setAgencyStripe(agency.id, { customerId, subId: subscriptionId });
            if (url) dest = url;
          } catch (e) { console.error("signup billing error:", (e && e.message) || e); /* fall back to the in-app 7-day trial */ }
        }
        return sendJSON(res, 200, { ok: true, url: dest, plan, mustChange: true }, { "set-cookie": makeSessionCookie("owner", agency.id) });
      } catch (e) {
        return sendJSON(res, 400, { error: e.message || "Could not create your account." });
      }
    }
    if (p === "/api/login" && method === "POST") {
      if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const pass = String(body.passcode || body.password || "");
      const remember = !!body.remember;
      await new Promise((r) => setTimeout(r, 300));
      if (!email || !pass) return sendJSON(res, 400, { error: "Enter your email and password." });
      // 1) developer
      const dev = getDeveloper();
      if (dev && email === dev.email && checkPass(pass, dev.passHash))
        return sendJSON(res, 200, { ok: true, role: "dev", url: "/dev", mustChange: !!dev.mustChange }, { "set-cookie": makeSessionCookie("dev", "dev", remember) });
      // Platform frozen: only the developer (handled above) can get in.
      if (isPlatformFrozen()) return sendJSON(res, 503, { error: "Meridian OS is temporarily unavailable. Please check back shortly." });
      // 2) agency owner
      const ag = getAgencyByOwnerEmail(email);
      if (ag && ag.ownerPassHash) {
        const until = ownerLocked(ag);
        if (until) return sendJSON(res, 423, lockedBody(until, "owner"));
        if (checkPass(pass, ag.ownerPassHash)) { ownerLoginOk(ag.id); return sendJSON(res, 200, { ok: true, role: "owner", url: "/owner", mustChange: !!ag.ownerMustChange }, { "set-cookie": makeSessionCookie("owner", ag.id, remember) }); }
        const lu = ownerLoginFail(ag.id);
        return lu ? sendJSON(res, 423, lockedBody(lu, "owner")) : sendJSON(res, 401, { error: "Email or password is incorrect." });
      }
      // 3) agent
      const agent = getAgentByEmail(email);
      if (agent && agent.passHash) {
        if (agentDenied(agent)) return sendJSON(res, 403, { error: "Your access has been revoked. You can request to have it restored.", denied: true, slug: agent.slug });
        const until = agentLocked(agent);
        if (until) return sendJSON(res, 423, lockedBody(until, "agent"));
        if (checkPass(pass, agent.passHash)) { agentLoginOk(agent.id); return sendJSON(res, 200, { ok: true, role: "agent", url: "/a/" + agent.slug + "/admin", mustChange: !!agent.mustChange }, { "set-cookie": makeSessionCookie("agent", agent.id, remember) }); }
        const lu = agentLoginFail(agent.id);
        return lu ? sendJSON(res, 423, lockedBody(lu, "agent")) : sendJSON(res, 401, { error: "Email or password is incorrect." });
      }
      return sendJSON(res, 401, { error: "Email or password is incorrect." });
    }
    // Public "request an account" — stored for the developer to approve. Never auto-creates access.
    if (p === "/api/request-account" && method === "POST") {
      if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendJSON(res, 400, { error: "Please enter your name and a valid email." });
      const r = addAccountRequest({ name, email, phone: body.phone, industry: body.industry, company: body.company, note: body.note });
      try {
        const dev = getDeveloper();
        const to = dev && dev.email;
        if (to) {
          const lines = [`New ${platformBrand()} account request`, "", `Name: ${name}`, `Email: ${email}`, body.phone ? `Phone: ${body.phone}` : "", body.industry ? `Industry: ${body.industry}` : "", body.company ? `Company: ${body.company}` : "", body.note ? `Note: ${body.note}` : "", "", `Review it in your developer console → Onboarding.`].filter(Boolean);
          sendEmail(to, `New account request — ${name}`, lines.join("\n")).catch(() => {});
        }
      } catch {}
      return sendJSON(res, 200, { ok: true, id: r.id });
    }

    // developer API + owner API
    if (p.startsWith("/api/dev/")) {
      const sub = p.slice("/api/dev/".length);
      const body = (method === "GET") ? {} : await readBody(req);
      const r = await handleDev(sub, method, body, req);
      return sendJSON(res, r.status, r.data, r.cookie ? { "set-cookie": r.cookie } : {});
    }
    if (p === "/api/brain" || p.startsWith("/api/brain/")) {
      const sub = p === "/api/brain" ? "" : p.slice("/api/brain/".length);
      const ph = sub.match(/^note-photo\/([a-f0-9]{12})\/(\d)$/);
      if (ph && method === "GET") {
        if (!brainAuthed(req) && !devSession(req)) return res.writeHead(401).end();
        const img = notePhoto(ph[1], ph[2]);
        if (!img) return res.writeHead(404).end();
        return res.writeHead(200, { "content-type": img.type, "cache-control": "private, max-age=86400" }).end(img.buf);
      }
      const body = (method === "GET") ? {} : await readBody(req, sub === "scan" ? 30e6 : 1e6);
      const r = await handleBrain(sub, method, body, req);
      return sendJSON(res, r.status, r.data, r.cookie ? { "set-cookie": r.cookie } : {});
    }
    if (p.startsWith("/api/owner/")) {
      const sub = p.slice("/api/owner/".length);
      const body = (method === "GET") ? {} : await readBody(req);
      const r = await handleOwner(sub, method, body, req);
      return sendJSON(res, r.status, r.data, r.cookie ? { "set-cookie": r.cookie } : {});
    }
    // Nexus extras (signed-in) + their public pages/API
    if (p === "/api/nexus/media/upload" && method === "POST") {
      if (!devSession(req)) return sendJSON(res, 401, { error: "Developer sign-in required." });
      if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
      const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (!MEDIA_TYPES.test(type)) return sendJSON(res, 415, { error: "That file type isn't supported. Use images, video (mp4, mov, webm), audio or PDF." });
      let buf; try { buf = await readRawBody(req, 200e6); } catch { return sendJSON(res, 413, { error: "Too large. Max 200 MB per file." }); }
      if (!buf.length) return sendJSON(res, 400, { error: "Empty file" });
      const n = nx(); const id = nxId(8);
      let name = "file"; try { name = decodeURIComponent(String(req.headers["x-file-name"] || "file")); } catch {}
      fs.writeFileSync(path.join(MEDIA_DIR, id), buf);
      let project = ""; try { project = decodeURIComponent(String(req.headers["x-project"] || "")); } catch {}
      const m = { id, key: nxId(12), name: cleanStr(name, 120) || "file", type, size: buf.length, project: cleanStr(project, 40), note: "", starred: false, createdAt: Date.now() };
      n.media.unshift(m); save();
      const { key, ...rest } = m;
      return sendJSON(res, 200, { ok: true, media: { ...rest, share: `/m/${m.id}/${key}` } });
    }
    const mf = p.match(/^\/api\/nexus\/media\/file\/([a-f0-9]{16})$/);
    if (mf && method === "GET") {
      if (!devSession(req)) return res.writeHead(401).end();
      const m = nx().media.find((x) => x.id === mf[1]); if (!m) return res.writeHead(404).end();
      return sendMediaFile(req, res, m);
    }
    const ms = p.match(/^\/m\/([a-f0-9]{16})\/([a-f0-9]{24})$/);
    if (ms && method === "GET") {
      const m = nx().media.find((x) => x.id === ms[1]);
      if (!m || m.key.length !== ms[2].length || !crypto.timingSafeEqual(Buffer.from(m.key), Buffer.from(ms[2]))) return res.writeHead(404).end();
      return sendMediaFile(req, res, m);
    }
    if (p.startsWith("/api/nexus/") && p !== "/api/nexus/github") {
      const sub = p.slice("/api/nexus/".length);
      const body = (method === "GET") ? {} : await readBody(req);
      const r = await handleNexus(sub, method, body, req);
      return sendJSON(res, r.status, r.data);
    }
    if (p.startsWith("/api/public/")) {
      const body = (method === "GET") ? {} : await readBody(req, 64e3);
      return handlePublicNexus(p, method, body, req, res);
    }
    if (p === "/talk") return serveStatic(res, path.join(PUB, "talk.html"), "no-cache");
    if (p === "/review" || p === "/reviews") return serveStatic(res, path.join(PUB, "review.html"), "no-cache");
    if (p === "/api/hub" || p.startsWith("/api/hub/")) {
      const sub = p === "/api/hub" ? "" : p.slice("/api/hub/".length);
      const body = (method === "GET") ? {} : await readBody(req);
      const r = await handleHub(sub, method, body, req);
      return sendJSON(res, r.status, r.data, r.cookie ? { "set-cookie": r.cookie } : {});
    }

    // dashboards
    if (p === "/dev" || p === "/developer") return serveStatic(res, path.join(PUB, "dev.html"), "no-cache");
    // Nexus: the command center. The Brain now lives inside it (embedded), /hub and /brain point here.
    if (p === "/nexus") return serveStatic(res, path.join(PUB, "nexus.html"), "no-cache");
    if (p === "/hub") return res.writeHead(302, { location: "/nexus" }).end();
    if (p === "/brain") {
      if (url.searchParams.get("embed") === "1") return serveStatic(res, path.join(PUB, "brain.html"), "no-cache");
      return res.writeHead(302, { location: "/nexus#brain" }).end();
    }
    if (p === "/scan") return serveStatic(res, path.join(PUB, "scan.html"), "no-cache");
    // Home-page hero background (video + still). Served with byte ranges,
    // which Safari on iPhone needs before it will play a video at all.
    const mm = p.match(/^\/media\/((?:hero-bg|card-demo)\.(?:mp4|jpg))$/);
    if (mm) return serveMedia(req, res, path.join(PUB, "media", mm[1]));
    if (p === "/" || p === "/home" || p === "/landing") return serveStatic(res, path.join(PUB, "landing.html"), "no-cache");
    if (p === "/pricing" || p === "/billing") return serveStatic(res, path.join(PUB, "pricing.html"), "no-cache");
    if (p === "/signup") return serveStatic(res, path.join(PUB, "signup.html"), "no-cache");
    if (p === "/terms" || p === "/terms-of-service") return serveStatic(res, path.join(PUB, "terms.html"), "no-cache");
    if (p === "/privacy" || p === "/privacy-policy") return serveStatic(res, path.join(PUB, "privacy.html"), "no-cache");
    if (p === "/login" || p === "/go") return serveStatic(res, path.join(PUB, "login.html"), "no-cache");
    if (p === "/owner") return serveStatic(res, path.join(PUB, "owner.html"), "no-cache");

    // per-agent routes: /a/:slug ...
    const am = p.match(/^\/a\/([a-z0-9-]+)(\/.*)?$/i);
    if (am) {
      const slug = am[1];
      const rest = am[2] || "";
      // Resolve the slug. Agents are tried FIRST and unchanged: when an agent owns the
      // slug, `card`, `owner` and `agent` are all that same agent and every path below
      // behaves byte-for-byte as before. Only when no agent matches do we fall back to
      // an extra card, where `card` is the card and `owner` is the agent who owns it.
      let card = getAgentBySlug(slug);
      let owner = card, isExtra = false;
      if (!card) {
        const xc = getCardBySlug(slug);
        if (xc) { card = xc; owner = getAgent(xc.agentId); isExtra = true; }
      }
      // An extra card with a missing/deleted owner is unreachable (never happens via
      // normal flow because deleting an agent cascades its cards).
      if (!card || (isExtra && !owner)) { res.writeHead(404, { "content-type": "text/html" }).end("<h1>Card not found</h1>"); return; }
      // Liveness is governed by the OWNER agent (+ their agency): suspending or revoking
      // the owner darkens their extra cards too. An extra card can also be turned off on
      // its own via card.active.
      const ag = agencyOf(owner);
      const live = owner.active && !owner.denied && !isPlatformFrozen() && (!ag || ag.active) && (isExtra ? card.active !== false : true);
      if (!live && !rest.startsWith("/api/auth") && !rest.startsWith("/admin") && rest !== "/api/request-reinstate") {
        res.writeHead(404, { "content-type": "text/html" }).end("<h1 style='font-family:sans-serif;text-align:center;margin-top:3rem'>This card is no longer active.</h1>"); return;
      }

      if (rest === "" || rest === "/") return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }).end(renderCardPage(card, req));
      if (rest === "/card.png") return serveCardImage(card, res, req);
      if (rest === "/photo.jpg") {
        if (!card.photoVer) { res.writeHead(404).end(); return; }
        try { const buf = fs.readFileSync(path.join(PHOTOS, card.id + ".jpg")); return res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000" }).end(buf); }
        catch { res.writeHead(404).end(); return; }
      }
      if (rest === "/admin" || rest === "/admin/") return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }).end(renderAdminPage(card));

      // agent APIs
      if (rest === "/api/card") return sendJSON(res, 200, await handleCard(card, url, req));
      if (rest === "/api/quote" && method === "POST") { if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" }); return sendJSON(res, 200, await handleQuote(card, await readBody(req), req, owner)); }
      if (rest === "/api/request-access" && method === "POST") { if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" }); return sendJSON(res, 200, await handleRequestAccess(card, await readBody(req), req)); }
      if (rest === "/api/click" && method === "POST") {
        if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
        const b = await readBody(req); const t = String(b.type || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24);
        if (t) { card.clicks = card.clicks || {}; card.clicks[t] = (card.clicks[t] || 0) + 1; card.clickTotal = (card.clickTotal || 0) + 1; save(); }
        return sendJSON(res, 200, { ok: true });
      }
      if (rest === "/api/request-reinstate" && method === "POST") {
        if (!sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
        if (!owner.denied) return sendJSON(res, 200, { ok: true }); // nothing to do
        requestReinstate(owner.id);
        try { const dev = getDeveloper(); if (dev && dev.email) sendEmail(dev.email, `Reinstatement request — ${owner.profile.name}`, `${owner.profile.name} (${owner.profile.email}) is asking to have their revoked ${platformBrand()} access restored. Review it in your developer console.`).catch(() => {}); } catch {}
        return sendJSON(res, 200, { ok: true });
      }

      if (rest.startsWith("/api/auth/")) {
        // Auth always runs against the OWNER agent: extra cards have no login of their
        // own, and signing in on an extra card's dashboard authenticates the owner.
        const action = rest.split("/").pop();
        const body = method === "GET" ? {} : await readBody(req);
        const r = await handleAgentAuth(owner, action, method, body, req);
        return sendJSON(res, r.status, r.data, r.cookie ? { "set-cookie": r.cookie } : {});
      }
      if (rest.startsWith("/api/admin/")) {
        const authed = agentSession(req);
        if (!authed || authed.id !== owner.id) return sendJSON(res, 401, { error: "Please sign in." });
        // Track when the person opens a dashboard (throttled to coalesce polling).
        if (!owner.lastOpenedAt || Date.now() - owner.lastOpenedAt > 60000) { owner.lastOpenedAt = Date.now(); save(); }
        if (method !== "GET" && !sameOrigin(req)) return sendJSON(res, 403, { error: "Not allowed" });
        const sub = rest.slice("/api/admin/".length);
        const body = method === "GET" ? {} : await readBody(req);
        const r = await handleAdmin(card, sub, method, body, req, owner, isExtra);
        return sendJSON(res, r.status, r.data, r.cookie ? { "set-cookie": r.cookie } : {});
      }
      res.writeHead(404).end("Not found"); return;
    }

    res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>");
  } catch (e) {
    console.error("server error:", e);
    try { sendJSON(res, 500, { error: "Server error" }); } catch {}
  }
});

initScanner(brainData);
// Feeds: stat files committed to the repo (feeds/*.json) and loaded on every boot.
// A scheduled job refreshes them from Metricool and pushes, so the numbers update with no typing.
function importFeeds() {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "feeds", "osc-tiktok.json");
  let feed; try { feed = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; }
  const b = brainData();
  // Lives on the PULSE project (Matt moved it there from OnlyScreenCrusader, Dec 6 2026).
  const n = b.nodes.find((x) => x.id === "pulse") || b.nodes.find((x) => x.region !== "core" && /^pulse$/i.test((x.title || "").trim()));
  if (!n || !feed || !feed.days) return;
  n.metrics ||= []; n.log ||= [];
  const want = [["followers", "Followers", "#", "level"], ["views", "Views", "#", "sum"], ["posts", "Posts published", "#", "sum"], ["likes", "Likes", "#", "sum"], ["engagement", "Engagement rate", "%", "level"]];
  const ids = {};
  for (const [k, name, unit, kind] of want) {
    let m = n.metrics.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!m) { m = { id: crypto.randomBytes(4).toString("hex"), name, unit, kind }; n.metrics.push(m); }
    m.src = "metricool"; m.kind = kind; ids[k] = m.id;
  }
  const order = Object.values(ids); n.metrics.sort((a, c) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(c.id) + 1 || 99));
  n.log = n.log.filter((e) => e.src !== "metricool");
  for (const [day, v] of Object.entries(feed.days)) {
    const t = Date.parse(day + "T17:00:00Z"); if (!Number.isFinite(t)) continue;
    for (const k of Object.keys(ids)) if (Number.isFinite(v[k])) n.log.push({ id: crypto.randomBytes(5).toString("hex"), m: ids[k], v: v[k], t, src: "metricool" });
  }
  n.log.sort((a, c) => c.t - a.t); n.log = n.log.slice(0, 3000);
  n.feed = { src: str(feed.source, 30), account: str(feed.account, 60), updated: str(feed.updated, 20), note: str(feed.note, 160) };
  if (feed.review && typeof feed.review === "object") n.review = feed.review; else delete n.review;
  save();
}
try { importFeeds(); } catch (e) { console.log("Feed import skipped:", e.message); }

// Close any tasks named in the commit Railway just deployed (no setup needed for this repo).
try {
  const msg = process.env.RAILWAY_GIT_COMMIT_MESSAGE || "";
  if (msg) { const c = autoCloseFromCommits([{ sha: process.env.RAILWAY_GIT_COMMIT_SHA || "", message: msg }], process.env.RAILWAY_GIT_REPO_NAME || "meridian-OS"); if (c.length) console.log("Nexus: auto-closed", c.map((x) => x.code).join(", ")); }
} catch (e) { console.log("Nexus auto-close skipped:", e.message); }
server.listen(PORT, () => console.log(`Meridian Team running on :${PORT} | billing ${billingOn() ? "on" : "off"}`));
