const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the report logic without bootstrapping the browser form.
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(`${__dirname}/app.js`, "utf8").split('const form = document.querySelector')[0], context);
const { parseRubric, pairComponents, renderReport, standaloneReport } = context;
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

test("raw and fenced JSON produce matching criteria and readable, escaped report fields", () => {
  const raw = jsonRubric(jsonCriterion);
  const fenced = ["\x60\x60\x60json", JSON.stringify({ criteria: [jsonCriterion] }, null, 2), "\x60\x60\x60"].join("\r\n");
  assert.equal(parseRubric(raw).format, "json");
  const report = renderReport(raw, fenced, true);
  assert.deepEqual(statuses(report), ["unchanged"]);
  for (const field of [
    "Check &lt;facts&gt; and evidence.", "Answer options", "Score: 0",
    "Justification required: No", "Error category: None", "Error category: Factual",
    "Error categories", "Factual"
  ]) assert.ok(report.includes(field), field);
  assert.match(standaloneReport(report), /<input type="checkbox" checked> Hide unchanged/);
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
});

test("duplicate JSON IDs fall back to names and text remains compatible", () => {
  const second = { ...jsonCriterion, title: "Style" };
  const before = jsonRubric(jsonCriterion, second);
  const after = jsonRubric(second, jsonCriterion);
  assert.deepEqual(statuses(renderReport(before, after)), ["unchanged", "unchanged"]);
  assert.deepEqual(statuses(renderReport(rubric([["Accuracy", "Old content"]]),
    jsonRubric(jsonCriterion))), ["modified"]);
});

test("criterion-level error category changes appear in their own section", () => {
  const after = { ...jsonCriterion, errorCategories: ["Factual", "Reasoning"] };
  const report = renderReport(jsonRubric(jsonCriterion), jsonRubric(after));
  assert.deepEqual(statuses(report), ["modified"]);
  assert.match(report, /Error categories<\/th><\/tr>[\s\S]*<mark class="word-change">Reasoning<\/mark>/);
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
