const { test } = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the report logic without bootstrapping the browser form.
const context = vm.createContext({
  crypto: webcrypto, Blob, Response, TextEncoder, TextDecoder,
  CompressionStream, DecompressionStream, btoa, atob
});
vm.runInContext(fs.readFileSync(`${__dirname}/app.js`, "utf8").split('const form = document.querySelector')[0], context);
const { parseRubric, pairComponents, renderReport, standaloneReport,
  reportTitle, encodeShare, decodeShare, renderSharedReport, compactSharePayload } = context;
const rubric = entries => entries.map(([name, body], i) => `${i + 1}.\nComponent: ${name}\n${body}`).join("\n\n");
const pairs = (before, after) => pairComponents(parseRubric(before).components, parseRubric(after).components);
const statuses = html => [...html.matchAll(/<section class="tile" data-status="([^"]+)"/g)].map(match => match[1]);
const base = [["Accuracy", "Correct facts"], ["Clarity", "Clear wording"], ["Style", "Readable prose"]];

test("insertion preserves unchanged components and displays both numbers", () => {
  const before = rubric(base);
  const after = rubric([base[0], ["Coverage", "All topics"], ...base.slice(1)]);
  const report = renderReport(before, after);
  assert.deepEqual(statuses(report), ["unchanged", "added", "unchanged", "unchanged"]);
  assert.match(report, /2\. Component: Clarity/);
  assert.match(report, /3\. Component: Clarity/);
  assert.deepEqual(statuses(standaloneReport(report)), statuses(report));
});

test("removal preserves unchanged components and the removed tile's position", () => {
  assert.deepEqual(statuses(renderReport(rubric(base), rubric([base[0], base[2]]))),
    ["unchanged", "removed", "unchanged"]);
});

test("same-name insertion matches content before reused numbers", () => {
  const before = rubric([["Accuracy", "First"], ["Accuracy", "Second"]]);
  const after = rubric([["Accuracy", "Inserted"], ["Accuracy", "First"], ["Accuracy", "Second"]]);
  const matched = pairs(before, after);
  assert.equal(matched[0].left, undefined);
  assert.equal(matched[1].left.number, "1");
  assert.equal(matched[2].left.number, "2");
  assert.deepEqual(statuses(renderReport(before, after)), ["added", "unchanged", "unchanged"]);
});

test("same-name removal does not pair against a reused number", () => {
  const before = rubric([["Accuracy", "First"], ["Accuracy", "Second"], ["Accuracy", "Third"]]);
  const after = rubric([["Accuracy", "First"], ["Accuracy", "Third"]]);
  assert.deepEqual(statuses(renderReport(before, after)), ["unchanged", "removed", "unchanged"]);
  assert.equal(pairs(before, after)[2].left.number, "3");
});

test("content edits remain modified after renumbering", () => {
  const after = [["Coverage", "New"], base[0], ["Clarity", "Clear and concise wording"], base[2]];
  assert.deepEqual(statuses(renderReport(rubric(base), rubric(after))),
    ["added", "unchanged", "modified", "unchanged"]);
});

test("identical duplicates are paired once each in original order", () => {
  const text = rubric([["Accuracy", "Same"], ["Accuracy", "Same"]]);
  const matched = pairs(text, text);
  assert.equal(matched[0].left.number, "1");
  assert.equal(matched[1].left.number, "2");
  assert.notEqual(matched[0].left, matched[1].left);
});

test("remaining same-name edit matches after reserving unchanged components", () => {
  const before = rubric([["Accuracy", "First"], ["Accuracy", "Second"]]);
  const after = rubric([["Coverage", "New"], ["Accuracy", "First edited"], ["Accuracy", "Second"]]);
  assert.deepEqual(statuses(renderReport(before, after)), ["added", "modified", "unchanged"]);
});

test("heading formats and trailing blank lines do not make numbering changes modified", () => {
  for (const [before, after] of [
    ["1: Component - Accuracy\nCorrect\n\n", "2: Component - Accuracy\nCorrect"],
    ["1. Component: Accuracy\nCorrect", "2.\nComponent: Accuracy\nCorrect"],
    ["1: Accuracy\nCorrect", "2: Accuracy\nCorrect"]
  ]) assert.deepEqual(statuses(renderReport(before, after)), ["unchanged"]);
});

test("name edits are still reported", () => {
  assert.deepEqual(statuses(renderReport(rubric(base), rubric([["ACCURACY", "Correct facts"], ...base.slice(1)]))),
    ["modified", "unchanged", "unchanged"]);
});

test("a single text rubric is readable with either side blank", () => {
  const text = `Reference notes\n\n${rubric(base)}`;
  const report = renderReport(text, "");
  assert.equal(renderReport(" \n\t", text), report);
  assert.match(report, />New rubric<\/h2>/);
  assert.match(report, /Reference notes/);
  assert.match(report, /1\. Accuracy/);
  assert.match(report, /Correct facts/);
  assert.doesNotMatch(report, /<table|data-status=|Hide unchanged/);
  assert.match(renderReport("", "An unstructured rubric."), /An unstructured rubric\./);
});

test("labeled text uses the same sections in New Rubric and the side-by-side diff", () => {
  const text = rubric([["Accuracy", [
    "Context for the reviewer.", "## Question", "Is the answer correct?", "",
    "**Description:** Check facts.", "Answer options:", "Pass", "Fail"
  ].join("\n")]]);
  const updated = text.replace("Check facts.", "Check citations.") + "\nError categories: Factual";
  const preview = renderReport("", updated);
  const diff = renderReport(text, updated);
  const fieldNames = [...preview.matchAll(/<h4>([^<]+)<\/h4>/g)].map(match => match[1]);
  assert.deepEqual(fieldNames, ["Question", "Description", "Answer options", "Error categories"]);
  const sections = [...diff.matchAll(/scope="rowgroup">(?:<label[^>]+><input[^>]+>)?([^<]+)(?:<\/label>)?<\/th><\/tr>(.*?)<\/tbody>/gs)];
  assert.deepEqual(sections.map(match => match[1]), fieldNames);
  const [, description] = sections;
  assert.match(description[2], /<mark class="word-change">citations<\/mark>/);
  assert.match(diff, /<td class="same"><span class="line">Context for the reviewer\.<\/span><\/td>/);
  assert.match(sections.at(-1)[2], /class="gap".*class="added"/);
});

const jsonRubric = (...criteria) => JSON.stringify({ criteria });
const jsonCriterion = {
  id: "accuracy",
  title: "Accuracy",
  questionText: "Is the response correct?",
  questionDescription: "Check <facts> and evidence.",
  answerOptions: [
    { text: "Correct", score: 0, requiresJustification: false, errorCategory: null },
    { text: "Incorrect", score: -1, requiresJustification: true, errorCategory: "Factual" }
  ],
  useAllSteps: false,
  steps: [],
  repeatForRubricContext: null,
  errorCategories: ["Factual"],
  useAllErrorCategories: false,
  required: false,
  defaultScore: null,
  fromBankId: null,
  index: 0
};

test("Bad evidence description keeps identical paragraphs aligned across blank lines", () => {
  const evidence = "Valid evidence: what the user, system or developer supplied; tool calls and their results; sources the agent opened; compaction summaries; subagent tool results.";
  const tables = "Tables: a cell claim's quote must decide that value for that row. A quote holding the same value in another row's context doesn't. On a calculated cell, the calculation in the rationale decides it: don't flag its quote for not stating the result.";
  const note = "**NOTE 1:** If part of the claim isn't established anywhere in the trajectory or permitted web evidence, the verdict is wrong: flag it under Wrong verdict, not here.";
  const guardrails = "Table guardrails (apply before counting):";
  const original = [
    "", evidence, "", "Don't flag a quote for being short.", "", tables,
    "", "Root error only: count the issue once.", "", "Proof: name the claim row.", "", guardrails
  ];
  const updated = [
    "", "Minor Issues:", "- Partial citation", "", "Non Issue:",
    "- The quote is short but from valid evidence", "- The root error is already flagged",
    "", note, "", evidence, "", tables, "", "Feedback: name the claim row.", "", guardrails
  ];
  const asRubric = description => jsonRubric({
    ...jsonCriterion, title: "Bad evidence", questionDescription: description.join("\n")
  });
  const report = renderReport(asRubric(original), asRubric(updated));
  assert.deepEqual(statuses(report), ["modified"]);
  for (const paragraph of [evidence, tables]) {
    const cell = `<td class="same"><span class="line">${paragraph}</span></td>`;
    assert.ok(report.includes(`<tr>${cell}${cell}</tr>`), paragraph);
  }
  const insertion = `<td class="gap"></td><td class="added"><span class="marker" aria-label="+ Added">+</span><span class="line">${note}</span></td>`;
  assert.ok(report.replace(/<mark class="word-change">|<\/mark>/g, "").includes(insertion), note);
});

test("raw and fenced JSON produce matching criteria and readable, escaped report fields", () => {
  const raw = jsonRubric(jsonCriterion);
  const fenced = ["\x60\x60\x60json", JSON.stringify({ criteria: [jsonCriterion] }, null, 2), "\x60\x60\x60"].join("\r\n");
  assert.equal(parseRubric(raw).format, "json");
  const report = renderReport(raw, fenced);
  assert.deepEqual(statuses(report), ["unchanged"]);
  for (const field of [
    "Check &lt;facts&gt; and evidence.", "Answer options", "Score: 0",
    "Justification required: No", "Error category: None", "Error category: Factual"
  ]) assert.ok(report.includes(field), field);
  assert.doesNotMatch(report, /Error categories/);
  assert.match(standaloneReport(report), /name="hide-unchanged" checked> Hide unchanged rubrics/);
  assert.match(standaloneReport(report), /name="show-minimal">\s*<span class="collapse-label">Collapse to minimal changes<\/span>/);
  const withMinimal = standaloneReport(renderReport(raw, fenced, true, true));
  assert.match(withMinimal, /name="hide-unchanged" checked> Hide unchanged rubrics/);
  assert.match(withMinimal, /name="show-minimal" checked>[\s\S]*?<span class="expand-label">Expand rubric fields<\/span>/);
  assert.match(standaloneReport(renderReport(raw, fenced, false)), /name="hide-unchanged"> Hide unchanged rubrics/);
});

test("field choices are independent and carry into the downloaded report", () => {
  const before = jsonRubric(jsonCriterion);
  const after = jsonRubric({ ...jsonCriterion, questionDescription: "Check <facts> and citations." });
  const report = renderReport(before, after, true, true, new Map([["component-1-field-0", false]]));
  const downloaded = standaloneReport(report);
  assert.match(downloaded, /id="component-1-field-0" aria-label="Hide unchanged text in Question">/);
  assert.match(downloaded, /id="component-1-field-2" aria-label="Hide unchanged text in Answer options" checked>/);

  const [, nonce, script] = downloaded.match(/<script nonce="([^"]+)">(.*?)<\/script>/s);
  assert.ok(downloaded.includes(`script-src 'nonce-${nonce}'`));
  const hide = { checked: true };
  const minimal = { checked: false };
  const fields = [{ checked: false }, { checked: true }];
  const nodes = new Map([['[name="hide-unchanged"]', hide], ['[name="show-minimal"]', minimal]]);
  let onChange;
  const document = { querySelector: () => ({
    addEventListener: (event, handler) => { onChange = handler; }
  }) };
  vm.runInNewContext(script, { document });
  const reportElement = { querySelector: selector => nodes.get(selector), querySelectorAll: () => fields };
  onChange({ currentTarget: reportElement, target: { matches: () => false } });
  assert.deepEqual(fields.map(field => field.checked), [false, true]);
  onChange({ currentTarget: reportElement, target: { matches: () => true } });
  assert.deepEqual(fields.map(field => field.checked), [false, false]);
  minimal.checked = true;
  onChange({ currentTarget: reportElement, target: { matches: () => true } });
  assert.deepEqual(fields.map(field => field.checked), [true, true]);
});

test("JSON matches unique IDs across title edits and keeps field changes aligned", () => {
  const before = jsonRubric(jsonCriterion);
  const after = jsonRubric({ ...jsonCriterion, title: "Factual accuracy", answerOptions: [
    { ...jsonCriterion.answerOptions[0], score: 2 },
    jsonCriterion.answerOptions[1]
  ] });
  const report = renderReport(before, after);
  assert.deepEqual(statuses(report), ["modified"]);
  assert.match(report, /Score: <mark class="word-change">0<\/mark>/);
  assert.match(report, /Score: <mark class="word-change">2<\/mark>/);
  assert.match(report, /<strong>1<\/strong> modified/);
  assert.doesNotMatch(report, /Error categories/);
});

test("duplicate JSON IDs fall back to names and text remains compatible", () => {
  const second = { ...jsonCriterion, title: "Style" };
  const before = jsonRubric(jsonCriterion, second);
  const after = jsonRubric(second, jsonCriterion);
  assert.deepEqual(statuses(renderReport(before, after)), ["unchanged", "unchanged"]);
  assert.deepEqual(statuses(renderReport(rubric([["Accuracy", "Old content"]]),
    jsonRubric(jsonCriterion))), ["modified"]);
});

test("added and removed criterion-level error categories appear in their own section", () => {
  const unchanged = "[All] [All] [Fail - Missing / Fabricated Evidence]";
  const removed = "[All] [All] [Non-Fail - Incorrect Citation Location]";
  for (const toRubric of [
    categories => jsonRubric({ ...jsonCriterion, errorCategories: categories }),
    categories => rubric([["Accuracy", ["Error categories:", ...categories].join("\n")]])
  ]) {
    const before = toRubric([unchanged, removed]);
    const after = toRubric([unchanged]);
    for (const [left, right, kind] of [[before, after, "removed"], [after, before, "added"]]) {
      const report = renderReport(left, right, true, true);
      assert.deepEqual(statuses(report), ["modified"]);
      const [, section] = report.match(/Error categories(?:<\/label>)?<\/th><\/tr>(.*?)<\/tbody>/s);
      assert.match(section, new RegExp(`class="${kind}"[^\\n]*Incorrect Citation Location`));
    }
    assert.doesNotMatch(renderReport(after, after, false), /Error categories|Missing \/ Fabricated Evidence/);
  }
});

test("ignored criterion fields neither display nor count as changes", () => {
  const after = {
    ...jsonCriterion,
    useAllSteps: true,
    steps: ["Ignored step"],
    repeatForRubricContext: "Ignored context",
    useAllErrorCategories: true,
    required: true,
    defaultScore: 15,
    id: "ignored-id",
    fromBankId: "ignored-bank",
    index: 5
  };
  const report = renderReport(jsonRubric(jsonCriterion), jsonRubric(after));
  assert.deepEqual(statuses(report), ["unchanged"]);
  assert.doesNotMatch(report, /Ignored |ignored-bank|ignored-id|Default score|Bank ID|Use all steps|Index:|Settings|Use all error categories|Source metadata|ID: accuracy/);
  assert.match(report, /Error category: Factual/);
});

test("a single JSON rubric displays its fields in the standalone report", () => {
  const raw = jsonRubric(jsonCriterion);
  const report = renderReport("", raw, true);
  assert.equal(renderReport(raw, " "), report);
  const downloaded = standaloneReport(report);
  assert.match(downloaded, />New rubric<\/h2>/);
  assert.match(downloaded, /Check &lt;facts&gt; and evidence\./);
  assert.match(downloaded, /<h4>Answer options<\/h4>/);
  assert.match(downloaded, /Score: 0/);
  assert.match(downloaded, /<h4>Error categories<\/h4>/);
  assert.doesNotMatch(downloaded, /<table|<mark|data-status=("|')added|Hide unchanged/);
});

test("both issue labels include their brackets and escape copied text", () => {
  const json = jsonRubric({ ...jsonCriterion, title: "[Fail - Accuracy]",
    answerOptions: [{ text: "[Non-Fail - Missing <detail>] and [Fail - Wrong & unsafe]" }] });
  const report = standaloneReport(renderReport("", json));
  assert.match(report, /<mark class="issue-fail">\[Fail - Accuracy\]<\/mark>/);
  assert.match(report, /<mark class="issue-non-fail">\[Non-Fail - Missing &lt;detail&gt;\]<\/mark>/);
  assert.match(report, /<mark class="issue-fail">\[Fail - Wrong &amp; unsafe\]<\/mark>/);
  assert.match(report, /\.issue-fail\{background:/);
  assert.match(report, /\.issue-non-fail\{background:/);
});

test("issue highlighting survives word changes and also applies to unchanged lines", () => {
  const before = rubric([["Accuracy", "[Fail - Wrong date]\n[Non-Fail - Typo]"]]);
  const after = rubric([["Accuracy", "[Fail - Wrong number]\n[Non-Fail - Typo]"]]);
  const report = renderReport(before, after);
  assert.match(report, /<mark class="issue-fail">\[Fail - Wrong <mark class="word-change">date<\/mark>\]<\/mark>/);
  assert.match(report, /<mark class="issue-fail">\[Fail - Wrong <mark class="word-change">number<\/mark>\]<\/mark>/);
  assert.equal([...report.matchAll(/<mark class="issue-non-fail">\[Non-Fail - Typo\]<\/mark>/g)].length, 2);
});

test("an explicit empty JSON rubric still counts as a populated comparison input", () => {
  const raw = jsonRubric(jsonCriterion);
  assert.match(renderReport(jsonRubric(), ""), /This rubric has no criteria/);
  assert.deepEqual(statuses(renderReport(jsonRubric(), raw)), ["added"]);
  assert.deepEqual(statuses(renderReport(raw, jsonRubric())), ["removed"]);
});

test("malformed and unrelated JSON get appropriate feedback", () => {
  assert.match(renderReport('{"criteria": [', ""), /Invalid JSON/);
  assert.match(parseRubric('{"criteria": [').error, /Invalid JSON/);
  assert.match(parseRubric('{"components": []}').error, /"criteria" array/);
  assert.match(parseRubric(jsonRubric(null)).error, /Criterion 1/);
  assert.match(parseRubric(jsonRubric({ answerOptions: [null] })).error, /Criterion 1/);
});

const sharePayload = (before, after, overrides = {}) => ({
  version: 1, title: "Rubric-Diff-Report", before: parseRubric(before), after: parseRubric(after),
  hideUnmodified: true, showMinimal: false, fieldStates: [], ...overrides
});

test("share links round-trip the report title, Unicode, and independent collapse settings", async () => {
  const before = jsonRubric(jsonCriterion);
  const after = jsonRubric({ ...jsonCriterion, questionDescription: "Check citations — café 🧪." });
  const payload = sharePayload(before, after, {
    title: reportTitle("  Résumé V2.html  "), hideUnmodified: true, showMinimal: true,
    fieldStates: [["component-1-field-0", false]]
  });
  const encoded = await encodeShare(payload);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  const decoded = await decodeShare(encoded);
  assert.equal(JSON.stringify(decoded), JSON.stringify(payload));
  assert.equal(decoded.title, "Résumé V2");
  assert.equal(renderSharedReport(decoded), renderReport(before, after, true, true,
    new Map(payload.fieldStates)));
  assert.match(renderSharedReport(decoded), /id="component-1-field-0" aria-label="Hide unchanged text in Question">/);
  assert.match(renderSharedReport(decoded), /id="component-1-field-2" aria-label="Hide unchanged text in Answer options" checked>/);
});

test("share links support single rubrics and hide ignored JSON metadata", async () => {
  const raw = JSON.stringify({ source: "PRIVATE_SOURCE_METADATA", criteria: [
    { ...jsonCriterion, useAllSteps: true, steps: ["PRIVATE_IGNORED_STEP"] }
  ] });
  const payload = sharePayload("", raw);
  const decoded = await decodeShare(await encodeShare(payload));
  assert.doesNotMatch(JSON.stringify(decoded), /PRIVATE_SOURCE_METADATA|PRIVATE_IGNORED_STEP/);
  assert.match(renderSharedReport(decoded), />New rubric<\/h2>/);
  assert.equal(renderSharedReport(decoded), renderReport("", raw));
});

test("share links reject corrupt, incompatible, or malformed payloads", async () => {
  const payload = sharePayload("Previous", "Updated");
  for (const encoded of ["", "<script>", "abc", (await encodeShare(payload)).slice(0, -12)]) {
    await assert.rejects(decodeShare(encoded));
  }
  for (const invalid of [
    { ...payload, version: 2 },
    { ...payload, title: "" },
    { ...payload, before: { format: "text", preamble: [], components: [{ name: "<script>" }] } },
    { ...payload, fieldStates: [["component-1-field-0", "false"]] }
  ]) await assert.rejects(decodeShare(await encodeShare(invalid)));
});

test("share report filename handling and HTML escaping", async () => {
  assert.equal(reportTitle(""), "Rubric-Diff-Report");
  assert.equal(reportTitle("  Diff v3.HTML  "), "Diff v3");
  const payload = sharePayload("1: Accuracy\nOld", "1: Accuracy\n<img src=x onerror=alert(1)>");
  const report = renderSharedReport(await decodeShare(await encodeShare(payload)));
  assert.doesNotMatch(report, /<img/);
  assert.match(report, /&lt;/);
});

test("compact links omit unchanged criteria while retaining changed tiles, numbering and collapse settings", async () => {
  const before = jsonRubric(
    { ...jsonCriterion, id: "a", title: "Unchanged", questionDescription: "EXCLUDED_UNCHANGED_TEXT" },
    { ...jsonCriterion, id: "b", title: "Changed" }
  );
  const after = jsonRubric(
    { ...jsonCriterion, id: "a", title: "Unchanged", questionDescription: "EXCLUDED_UNCHANGED_TEXT" },
    { ...jsonCriterion, id: "b", title: "Changed", questionDescription: "Updated description" }
  );
  const payload = sharePayload(before, after, {
    showMinimal: true, fieldStates: [["component-1-field-0", false], ["component-2-field-0", false]]
  });
  const compact = await decodeShare(await encodeShare(compactSharePayload(payload)));
  assert.equal(compact.version, 2);
  assert.equal(compact.compact.unchanged, 1);
  assert.doesNotMatch(JSON.stringify(compact), /EXCLUDED_UNCHANGED_TEXT/);
  const report = renderSharedReport(compact);
  const full = renderSharedReport(payload);
  assert.equal(report.match(/<section class="tile" data-status="modified"[\s\S]*?<\/section>/)[0],
    full.match(/<section class="tile" data-status="modified"[\s\S]*?<\/section>/)[0]);
  assert.deepEqual(statuses(report), ["modified"]);
  assert.match(report, /<strong>1<\/strong> unchanged/);
  assert.match(report, /Compact report: unchanged criteria are omitted/);
  assert.match(report, /id="component-2-field-0" aria-label="Hide unchanged text in Question">/);
  assert.doesNotMatch(report, /Hide unchanged rubrics/);
});

test("compact link supports an entirely unchanged comparison", async () => {
  const text = rubric(base);
  const compact = await decodeShare(await encodeShare(compactSharePayload(sharePayload(text, text))));
  const report = renderSharedReport(compact);
  assert.match(report, /<strong>3<\/strong> unchanged/);
  assert.match(report, /No modified, added, or removed components/);
  assert.doesNotMatch(report, /No criteria to compare|component-1/);
});

test("compact link preserves original pairing for added, removed and edited criteria", async () => {
  const before = rubric([["Accuracy", "A"], ["Clarity", "B"], ["Style", "C"]]);
  const after = rubric([["Accuracy", "A"], ["New", "D"], ["Style", "Edited C"]]);
  const compact = await decodeShare(await encodeShare(compactSharePayload(sharePayload(before, after))));
  assert.deepEqual(statuses(renderSharedReport(compact)), ["added", "removed", "modified"]);
});

test("compact links substantially reduce length for large rubrics with few changed criteria", async t => {
  const entries = Array.from({ length: 60 }, (_, i) => [
    `Criterion ${i}`, Array.from({ length: 15 }, (_, j) =>
      `Evidence detail ${i}-${j}: ${require("node:crypto").createHash("sha256").update(`${i}-${j}`).digest("hex")}`).join("\n")
  ]);
  const before = rubric(entries);
  const after = rubric(entries.map((entry, i) => i === 24 ? [entry[0], entry[1] + "\nNew evidence"] : entry));
  const payload = sharePayload(before, after);
  const full = await encodeShare(payload);
  const compact = await encodeShare(compactSharePayload(payload));
  t.diagnostic(`Full: ${full.length} chars; compact: ${compact.length} chars`);
  assert.ok(compact.length < full.length * 0.1);
});
