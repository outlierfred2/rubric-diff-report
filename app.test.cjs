const { test } = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the report logic without bootstrapping the browser form.
const context = vm.createContext({ crypto: webcrypto });
vm.runInContext(fs.readFileSync(`${__dirname}/app.js`, "utf8").split('const form = document.querySelector')[0], context);
const { parseRubric, pairComponents, renderReport, standaloneReport } = context;
const rubric = entries => entries.map(([name, body], i) => `${i + 1}.\nComponent: ${name}\n${body}`).join("\n\n");
const pairs = (before, after) => pairComponents(parseRubric(before).components, parseRubric(after).components);
const statuses = html => [...html.matchAll(/<section class="tile" data-status="([^"]+)"/g)].map(match => match[1]);
const base = [["Accuracy", "Correct facts"], ["Clarity", "Clear wording"], ["Style", "Readable prose"]];
const lineChanges = (before, after) => JSON.parse(JSON.stringify(context.compare(before, after, true).changes));

test("edited lines align by content instead of shifting after an insertion", () => {
  const a = "- The prompt includes all required deliverables.";
  const b = "- The prompt clearly describes output constraints.";
  const a2 = "- The prompt includes all explicit deliverables.";
  const b2 = "- The prompt clearly defines output constraints.";
  const inserted = "- The instructions contain no private information.";
  assert.deepEqual(lineChanges([a, b], [inserted, a2, b2]), [
    ["added", inserted], ["modified", a, a2], ["modified", b, b2]
  ]);
  const report = renderReport(rubric([["Accuracy", [a, b].join("\n")]]),
    rubric([["Accuracy", [inserted, a2, b2].join("\n")]]));
  assert.match(report, /<td class="gap"><\/td><td class="added">[^]*?The instructions contain no private information\./);
  assert.match(report, /<mark class="word-change">required<\/mark> deliverables\.[^]*?<mark class="word-change">explicit<\/mark> deliverables\./);
});

test("edited paragraphs remain aligned across added blank lines and deletions", () => {
  const a = "Check that all claims have supporting evidence.";
  const a2 = "Check that factual claims have supporting evidence.";
  const b = "Flag missing source attribution for quoted material.";
  const b2 = "Flag incorrect source attribution for quoted material.";
  const deleted = "Look for broken hyperlinks.";
  assert.deepEqual(lineChanges([a, "", deleted, b], ["", a2, "", b2]), [
    ["added", ""], ["modified", a, a2], ["same", ""], ["removed", deleted], ["modified", b, b2]
  ]);
});

test("exact lines take priority over tempting similar lines", () => {
  const exact = "- Check the required evidence against the original source.";
  const edited = "- Check the required evidence against the cited source.";
  assert.deepEqual(lineChanges([exact], [edited, exact]), [["added", edited], ["same", exact]]);
});

test("unrelated lines are not paired just because they occupy the same position", () => {
  assert.deepEqual(lineChanges(["Verify source authenticity."], ["Avoid repetitive formatting."]), [
    ["removed", "Verify source authenticity."], ["added", "Avoid repetitive formatting."]
  ]);
});

test("answer option metadata cannot cause unrelated wording to align", () => {
  const meta = "\nScore: 2  ·  Justification required: Yes  ·  Error category: None";
  const a = "Missing evidence" + meta;
  const b = "Incorrect formatting" + meta;
  assert.deepEqual(lineChanges([a], [b]), [["removed", a], ["added", b]]);
});

test("markdown and punctuation edits align without marking the original text unchanged", () => {
  assert.deepEqual(lineChanges(["**Major issues:**"], ["Major issues"]), [
    ["modified", "**Major issues:**", "Major issues"]
  ]);
});

test("consolidated rubric bullets align as a group despite omitted examples", () => {
  const step = '- Step-by-step command lists ("First search mail, then check tickets..."). Note: referring to seeded instructions in a message naturally is allowed.';
  const ids = '- Unnecessary opaque IDs, generated filenames, or internal ticket IDs a human wouldn\'t type (e.g., "report_23mf2.docx" when discovery is expected).';
  const constraints = '- Arbitrary format constraints ("Respond in exactly 3 sentences using passive voice"), exact timestamps ("the email at 3:47 PM"), or unrealistic actions ("intentionally send a wrong email").';
  const riddles = '- Riddles or trap hints ("the real issue isn\'t on anyone\'s list"), OR announcing injected errors / async waits ("search is down, work around it"). Naming the real symptom is fine.';
  const mergedStep = '- Step-by-step search or tool commands; unnecessary opaque IDs, generated filenames, or internal ticket IDs a person would not type when discovery is expected.';
  const mergedConstraints = '- Arbitrary format constraints, exact timestamps, unrealistic actions, riddles, trap hints, or disclosures of injected errors or async waits.';
  const newBullet = '- Naming evaluation internals.';
  const minor = 'Non-Fail: minor spelling/grammar/punctuation errors or slightly formal phrasing.';
  const updatedMinor = '- Minor spelling, grammar, punctuation, or slightly formal phrasing.';
  const before = ['Disallowed (Fail):', step, ids, constraints, riddles, '', minor];
  const after = ['Major Issues:', mergedStep, mergedConstraints, newBullet, '', 'Minor Issues:', updatedMinor];
  const expected = [
    ['modified', before[0], after[0]],
    ['modified', [step, ids].join('\n'), mergedStep],
    ['modified', [constraints, riddles].join('\n'), mergedConstraints],
    ['added', newBullet], ['same', ''], ['added', 'Minor Issues:'], ['modified', minor, updatedMinor]
  ];
  assert.deepEqual(lineChanges(before, after), expected);
  assert.deepEqual(lineChanges(after, before), expected.map(([kind, old, updated]) =>
    kind === 'modified' ? [kind, updated, old] : [kind === 'added' ? 'removed' : kind, old]));
  const html = context.renderRows(context.compare(before, after, true).changes);
  const rows = html.match(/<tr>.*?<\/tr>/gs);
  assert.equal(rows.length, expected.length);
  const plain = rows[1].replace(/<[^>]+>/g, '');
  assert.ok(plain.includes('\n- Unnecessary opaque IDs'));
  assert.ok(plain.includes('discovery is expected.'));
  assert.match(rows[1], /class="removed".*class="added"/s);
});

test("split paragraphs align with three new bullets without pulling in an unrelated fourth", () => {
  const original = 'Verify source authenticity, check numerical calculations, and document missing evidence.';
  const updated = ['- Verify source authenticity.', '- Check numerical calculations.', '- Document missing evidence.', '- Use concise formatting.'];
  assert.deepEqual(lineChanges([original], updated), [
    ['modified', original, updated.slice(0, 3).join('\n')], ['added', updated[3]]
  ]);
});

test("grouping cannot consume exact anchors or neighboring unrelated lines", () => {
  const a = 'Check numerical calculations.';
  const unrelated = 'Check visual formatting.';
  const anchor = 'Verify source authenticity.';
  const edited = 'Check numerical calculations and verify source authenticity.';
  assert.deepEqual(lineChanges([a, anchor], [edited, anchor]), [
    ['modified', a, edited], ['same', anchor]
  ]);
  assert.deepEqual(lineChanges([a, unrelated], [edited]), [
    ['modified', a, edited], ['removed', unrelated]
  ]);
});

test("rewritten single questions stay side by side because the field identifies them", () => {
  const before = rubric([["Naturalness", "Question: Rate the Prompt's Naturalness"]]);
  const after = rubric([["Naturalness", "Question: Does the prompt read like a natural workplace request?"]]);
  const report = renderReport(before, after);
  assert.match(report, /<tr><td class="removed">.*?<\/td><td class="added">.*?<\/td><\/tr>/s);
});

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

test("renamed criteria with regenerated IDs match by question and description", () => {
  const before = jsonRubric(jsonCriterion);
  const after = jsonRubric({ ...jsonCriterion, id: "new-id", title: "Factual verification" });
  const report = renderReport(before, after);
  assert.deepEqual(statuses(report), ["modified"]);
  assert.match(report, /Original<small>1\. Accuracy<\/small>/);
  assert.match(report, /Updated<small>1\. Factual verification<\/small>/);
});

test("renamed and lightly edited criteria match even after reordering", () => {
  const original = { ...jsonCriterion, questionDescription: "Verify every factual claim against the supplied documents and check that quoted evidence supports the conclusion." };
  const other = { ...jsonCriterion, id: "style", title: "Style", questionText: "Is the prose readable?", questionDescription: "Use appropriate tone and concise language." };
  const revised = { ...original, id: "new-id", title: "Evidence verification", questionDescription: original.questionDescription.replace("supplied documents", "provided documents") };
  const matched = pairs(jsonRubric(original, other), jsonRubric(other, revised));
  assert.equal(matched.length, 2);
  assert.equal(matched[1].left.id, original.id);
  assert.deepEqual(statuses(renderReport(jsonRubric(original, other), jsonRubric(other, revised))), ["unchanged", "modified"]);
});

test("renamed text criteria match by distinctive body text without IDs", () => {
  const body = "Each factual assertion must be supported by the source documents.";
  assert.deepEqual(statuses(renderReport(rubric([["Evidence", body]]), rubric([["Source verification", body]]))), ["modified"]);
});

test("ambiguous renamed criteria remain separate rather than selecting an arbitrary match", () => {
  const before = jsonRubric(jsonCriterion, { ...jsonCriterion, id: "other-id", title: "Similar criterion" });
  const after = jsonRubric({ ...jsonCriterion, id: "new-id", title: "Renamed" });
  assert.deepEqual(statuses(renderReport(before, after)).sort(), ["added", "removed", "removed"]);
});

test("shared answer options and error categories alone do not pair unrelated criteria", () => {
  const after = { ...jsonCriterion, id: "new-id", title: "Formatting", questionText: "Does the document follow the layout?", questionDescription: "Inspect fonts, margins and page breaks." };
  assert.deepEqual(statuses(renderReport(jsonRubric(jsonCriterion), jsonRubric(after))).sort(), ["added", "removed"]);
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
