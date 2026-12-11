"use strict";

const lines = text => text === "" ? [] : text.split(/\r\n?|\n/);

function compare(before, after, prioritizeText = false) {
  const changes = [];
  let start = 0;
  let endBefore = before.length;
  let endAfter = after.length;
  while (start < endBefore && start < endAfter && before[start] === after[start]) {
    changes.push(["same", before[start++]]);
  }
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }

  const height = endBefore - start;
  const width = endAfter - start;
  const stride = width + 1;
  // Bound the table so large, unrelated inputs remain usable.
  const coarse = height > 0 && width > 0 && (height + 1) * stride > 4_000_000;
  let left = start;
  let right = start;
  if (height && width && !coarse) {
    // A text match outweighs every possible blank match in this section.
    const textWeight = Math.min(height, width) + 1;
    const weights = prioritizeText
      ? before.slice(start, endBefore).map(line => line.trim() ? textWeight : 1)
      : [];
    const matches = new Uint32Array((height + 1) * stride);
    for (let i = height - 1; i >= 0; i--) {
      for (let j = width - 1; j >= 0; j--) {
        const cell = i * stride + j;
        const skipScore = Math.max(matches[cell + 1], matches[cell + stride]);
        matches[cell] = before[start + i] === after[start + j]
          ? Math.max(skipScore, (weights[i] ?? 1) + matches[cell + stride + 1])
          : skipScore;
      }
    }
    while (left < endBefore && right < endAfter) {
      const i = left - start;
      const cell = i * stride + right - start;
      const matchScore = (weights[i] ?? 1) + matches[cell + stride + 1];
      if (before[left] === after[right] && matchScore === matches[cell]) {
        changes.push(["same", before[left++]]);
        right++;
      } else if (matches[cell + stride] >= matches[cell + 1]) {
        changes.push(["removed", before[left++]]);
      } else {
        changes.push(["added", after[right++]]);
      }
    }
  }
  while (left < endBefore) changes.push(["removed", before[left++]]);
  while (right < endAfter) changes.push(["added", after[right++]]);
  while (left < before.length) changes.push(["same", before[left++]]);
  return { changes, coarse };
}

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\r": "&#13;", "\0": "␀" };
const escapeHTML = text => text.replace(/[&<>\r\0]/g, character => entities[character]);

function renderRubricText(text, wordChanges = []) {
  let cursor = 0;
  let nextChange = 0;
  const renderUntil = end => {
    let html = "";
    while (nextChange < wordChanges.length && wordChanges[nextChange][0] < end) {
      const [start, stop] = wordChanges[nextChange];
      const markStart = Math.max(start, cursor);
      const markEnd = Math.min(stop, end);
      html += escapeHTML(text.slice(cursor, markStart));
      html += `<mark class="word-change">${escapeHTML(text.slice(markStart, markEnd))}</mark>`;
      cursor = markEnd;
      // Resume a change that crosses an issue label boundary in the next segment.
      if (stop > end) break;
      nextChange++;
    }
    html += escapeHTML(text.slice(cursor, end));
    cursor = end;
    return html;
  };

  let html = "";
  for (const match of text.matchAll(/\[(Non-Fail|Fail)[ \t]*-[ \t]*[^\[\]\r\n]+\]/gi)) {
    const kind = match[1].toLowerCase();
    html += renderUntil(match.index);
    html += `<mark class="issue-${kind}">${renderUntil(match.index + match[0].length)}</mark>`;
  }
  return html + renderUntil(text.length);
}

const explicitHeading = /^\s*(\d+)(?:\s*:\s*Component\s*[-–—]|\s*\.\s*Component\s*:)\s*(\S.*?)\s*$/i;
const numberedHeading = /^\s*(\d+)\s*:\s*(\S.*?)\s*$/;
const numberLine = /^\s*(\d+)\s*\.\s*$/;
const componentLine = /^\s*Component\s*:\s*(\S.*?)\s*$/i;
const fieldLabels = ["Question", "Description", "Answer options", "Error categories"];
const textFieldHeading = /^(?:#{1,6}\s+)?(?:\*\*)?(Question|Description|Answer options|Error categories)(?:\*\*)?(?::(?:\*\*)?[ \t]*(.*)|[ \t]*)$/i;

function parseRubric(text) {
  const source = text.trim();
  if (!source) return { format: "blank", preamble: [], components: [] };
  const fence = source.match(/^\x60{3}(json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i);
  const candidate = (fence?.[2] ?? source).trim();
  if (fence?.[1] || /^(?:\{\s*(?:"|'|criteria\s*:|}|$)|\[\s*(?:\{|\]|$))/.test(candidate)) {
    return parseJSONRubric(candidate);
  }
  return { format: "text", ...parseTextRubric(text) };
}

function parseJSONRubric(text) {
  let rubric;
  try {
    rubric = JSON.parse(text);
  } catch {
    return { error: "Invalid JSON. Check that the entire rubric was copied." };
  }
  if (!Array.isArray(rubric?.criteria)) {
    return { error: 'Rubric JSON must contain a "criteria" array.' };
  }
  const isObject = value => value && typeof value === "object" && !Array.isArray(value);
  for (const [index, criterion] of rubric.criteria.entries()) {
    if (!isObject(criterion) || (criterion.answerOptions != null &&
        (!Array.isArray(criterion.answerOptions) || !criterion.answerOptions.every(isObject)))) {
      return { error: `Criterion ${index + 1} must be an object with an array of answer option objects, if provided.` };
    }
  }
  return { format: "json", preamble: [], components: rubric.criteria.map(jsonComponent) };
}

function displayValue(value) {
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return value;
  return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function setting(label, value) {
  return value === undefined ? [] : [`${label}: ${displayValue(value)}`];
}

function jsonComponent(criterion, index) {
  const number = String(index + 1);
  const name = [criterion.title, criterion.questionText].find(value =>
    typeof value === "string" && value.trim())?.trim() ?? "Untitled criterion";
  const fields = [
    ["Question", criterion.questionText === undefined ? [] : lines(displayValue(criterion.questionText))],
    ["Description", criterion.questionDescription === undefined ? [] : lines(displayValue(criterion.questionDescription))],
    ["Answer options", Array.isArray(criterion.answerOptions) && criterion.answerOptions.length
      ? criterion.answerOptions.map(option => [
        option.text === undefined ? "Untitled option" : displayValue(option.text),
        [
          ...setting("Score", option.score),
          ...setting("Justification required", option.requiresJustification),
          ...setting("Error category", option.errorCategory)
        ].join("  ·  ")
      ].filter(Boolean).join("\n"))
      : criterion.answerOptions === undefined ? [] : ["None"]],
    ["Error categories", Array.isArray(criterion.errorCategories) && criterion.errorCategories.length
      ? criterion.errorCategories.map(displayValue)
      : criterion.errorCategories === undefined ? [] : ["None"]]
  ];
  const id = typeof criterion.id === "string" && criterion.id.trim() ? criterion.id : undefined;
  return {
    id, number, name, heading: `${number}. ${name}`, fields,
    content: fields.flatMap(([label, values]) => values.length ? [label, ...values.flatMap(lines), ""] : [])
  };
}

function parseTextRubric(text) {
  const input = lines(text);
  const readHeading = index => {
    const line = input[index];
    const inline = line.match(explicitHeading);
    if (inline) return { number: inline[1], name: inline[2], heading: line.trim(), size: 1 };
    const number = line.match(numberLine);
    const component = number && input[index + 1]?.match(componentLine);
    if (component) {
      return { number: number[1], name: component[1],
        heading: `${line.trim()} ${input[index + 1].trim()}`, size: 2 };
    }
  };
  const hasExplicitHeadings = input.some((_, index) => readHeading(index));
  const preamble = [];
  const components = [];
  let content = preamble;
  for (let index = 0; index < input.length; index++) {
    const line = input[index];
    let heading = readHeading(index);
    if (!heading && !hasExplicitHeadings) {
      const plain = line.match(numberedHeading);
      if (plain) heading = { number: plain[1], name: plain[2], heading: line.trim(), size: 1 };
    }
    if (heading) {
      const { size, ...component } = heading;
      content = [];
      components.push({ ...component, content });
      index += size - 1;
    } else {
      content.push(line);
    }
  }
  for (const component of components) {
    const fields = parseTextFields(component.content);
    if (fields) component.fields = fields;
  }
  return { preamble, components };
}

function parseTextFields(content) {
  const fields = new Map([[null, []]]);
  let current = fields.get(null);
  for (const line of content) {
    const heading = line.trimStart().match(textFieldHeading);
    const label = heading && fieldLabels.find(field => field.toLowerCase() === heading[1].toLowerCase());
    if (!label || fields.has(label)) {
      current.push(line);
      continue;
    }
    current = heading[2] ? [heading[2]] : [];
    fields.set(label, current);
  }
  if (fields.size === 1) return;
  return [null, ...fieldLabels].filter(label => fields.has(label))
    .map(label => [label, trimTrailingBlanks(fields.get(label))]);
}

function groupComponents(components, key) {
  const groups = new Map();
  for (const component of components) {
    const value = key(component);
    if (value === undefined) continue;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(component);
  }
  return groups;
}

function pairComponents(before, after) {
  const byOriginal = new Map();
  const pairs = after.map(right => ({ right, removedBefore: [] }));
  const byUpdated = new Map(pairs.map(pair => [pair.right, pair]));
  const match = (left, right) => {
    const pair = byUpdated.get(right);
    pair.left = left;
    byOriginal.set(left, pair);
  };

  const originalIds = groupComponents(before, component => component.id);
  const updatedIds = groupComponents(after, component => component.id);
  for (const [id, rightGroup] of updatedIds) {
    const leftGroup = originalIds.get(id);
    if (leftGroup?.length === 1 && rightGroup.length === 1) match(leftGroup[0], rightGroup[0]);
  }

  const nameKey = component => component.name.toLowerCase();
  const originals = groupComponents(before.filter(left => !byOriginal.has(left)), nameKey);
  const updates = groupComponents(after.filter(right => !byUpdated.get(right).left), nameKey);
  for (const [name, rightGroup] of updates) {
    const leftGroup = originals.get(name) ?? [];
    // Reserve identical components before considering numbers. An insertion can
    // reuse an old number, especially when several components share a name.
    const byContent = new Map();
    const contentKey = component => JSON.stringify(trimTrailingBlanks(component.content));
    for (const left of [...leftGroup].reverse()) {
      const key = contentKey(left);
      if (!byContent.has(key)) byContent.set(key, []);
      byContent.get(key).push(left);
    }
    for (const right of rightGroup) {
      const candidates = byContent.get(contentKey(right));
      if (candidates?.length) match(candidates.pop(), right);
    }

    const remainingLeft = leftGroup.filter(left => !byOriginal.has(left));
    const remainingRight = rightGroup.filter(right => !byUpdated.get(right).left);
    if (remainingLeft.length === 1 && remainingRight.length === 1) {
      match(remainingLeft[0], remainingRight[0]);
    } else {
      // For ambiguous edited duplicates, retain the unique-number fallback.
      for (const right of remainingRight) {
        const candidates = remainingLeft.filter(left => left.number === right.number);
        if (candidates.length === 1 &&
            remainingRight.filter(item => item.number === right.number).length === 1) {
          match(candidates[0], right);
        }
      }
    }
  }

  // Keep removed tiles near their original neighbors while using the updated order.
  const trailing = [];
  let removed = trailing;
  for (let index = before.length - 1; index >= 0; index--) {
    const left = before[index];
    const pair = byOriginal.get(left);
    if (pair) removed = pair.removedBefore;
    else removed.push({ left });
  }
  return pairs.flatMap(pair => [...pair.removedBefore.reverse(), pair]).concat(trailing.reverse());
}

function trimTrailingBlanks(block) {
  let end = block.length;
  while (end && !block[end - 1].trim()) end--;
  return block.slice(0, end);
}

function highlightWords(before, after) {
  const tokens = text => text.match(/[\p{L}\p{N}\p{M}_]+|\s+|[^\p{L}\p{N}\p{M}_\s]/gu) ?? [];
  const { changes } = compare(tokens(before ?? ""), tokens(after ?? ""));
  return [[before ?? "", "added"], [after ?? "", "removed"]].map(([text, skip]) => {
    const ranges = [];
    let offset = 0;
    for (const [kind, value] of changes) {
      if (kind === skip) continue;
      const end = offset + value.length;
      if (kind !== "same" && value.trim()) {
        // Join adjacent changed tokens, including shared spaces between changed words.
        const last = ranges.at(-1);
        if (last && !text.slice(last[1], offset).trim()) last[1] = end;
        else ranges.push([offset, end]);
      }
      offset = end;
    }
    return renderRubricText(text, ranges);
  });
}

function renderRows(changes) {
  const rows = [];
  let removed = [];
  let added = [];
  const cell = (value, kind, highlighted = renderRubricText(value ?? "")) => {
    if (value === undefined) return '<td class="gap"></td>';
    const label = { added: "+ Added", removed: "− Removed" }[kind];
    const marker = label ? `<span class="marker" aria-label="${label}">${label[0]}</span>` : "";
    return `<td class="${kind}">${marker}<span class="line">${highlighted}</span></td>`;
  };
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index++) {
      const [original, updated] = highlightWords(removed[index], added[index]);
      rows.push(`<tr>${cell(removed[index], "removed", original)}${cell(added[index], "added", updated)}</tr>`);
    }
    removed = [];
    added = [];
  };
  for (const [kind, value] of changes) {
    if (kind === "same") {
      flush();
      rows.push(`<tr>${cell(value, "same")}${cell(value, "same")}</tr>`);
    } else {
      (kind === "removed" ? removed : added).push(value);
    }
  }
  flush();
  return rows.join("");
}

function renderTile(id, title, left, right, originalHeading, updatedHeading,
  headingChanged = originalHeading !== updatedHeading, fields, collapseFields = false, fieldStates) {
  const sections = (fields ?? [[null, left, right]]).map(([label, before, after]) => {
    const { changes, coarse } = compare(trimTrailingBlanks(before ?? []), trimTrailingBlanks(after ?? []), true);
    return { label, changes, coarse, changed: changes.some(([kind]) => kind !== "same") };
  });
  const kind = !left ? "added" : !right ? "removed"
    : headingChanged || sections.some(section => section.changed)
      ? "modified" : "unchanged";
  const columnHeading = (label, block, heading) => {
    const detail = block ? heading : "Component absent";
    return `<th scope="col">${label}${detail ? `<small>${renderRubricText(detail)}</small>` : ""}</th>`;
  };
  const rows = sections.map(({ label, changes, changed }) => {
    if (label === "Error categories" && !changed) return "";
    let headingText = label;
    if (label && changes.some(([kind]) => kind === "same")) {
      const fieldId = `${id}-field-${fieldLabels.indexOf(label)}`;
      const collapsed = fieldStates?.get(fieldId) ?? collapseFields;
      headingText = `<label class="field-option"><input type="checkbox" name="collapse-field" id="${fieldId}" aria-label="Hide unchanged text in ${label}"${collapsed ? " checked" : ""}>${label}</label>`;
    }
    const heading = label ? `<tr class="field-heading"><th colspan="2" scope="rowgroup">${headingText}</th></tr>` : "";
    const body = renderRows(changes);
    return heading || body ? `<tbody${label ? "" : ' class="unlabeled-field"'}>${heading}${body}</tbody>` : "";
  }).join("");
  const html = `<section class="tile" data-status="${kind}" aria-labelledby="${id}">
<header class="tile-heading"><h3 id="${id}">${renderRubricText(title)}</h3><span class="badge ${kind}">${kind}</span></header>
<table aria-labelledby="${id}"><thead><tr>
${columnHeading("Original", left, originalHeading)}${columnHeading("Updated", right, updatedHeading)}
</tr></thead>${rows}</table>
${sections.some(section => section.coarse) ? "<p>Large sections are shown as a single replacement.</p>" : ""}
</section>`;
  return { kind, html };
}

function pairFields(left, right) {
  if ((left && !left.fields) || (right && !right.fields)) return;
  const before = new Map(left?.fields);
  const after = new Map(right?.fields);
  return [null, ...fieldLabels]
    .filter(label => before.get(label)?.length || after.get(label)?.length)
    .map(label => [label, before.get(label), after.get(label)]);
}

const reportCredit = '<p class="report-credit">Generated by <a href="https://outlierfred2.github.io/rubric-diff-report/">Rubric Diff Report</a></p>';
const componentTitle = component => `${component.number}. ${component.name}`;

function singleRubric(original, updated) {
  if (original.format === "blank" && updated.format !== "blank") return updated;
  if (updated.format === "blank" && original.format !== "blank") return original;
}

function renderNewRubric(rubric) {
  const paragraph = content => `<p class="line">${renderRubricText(content.join("\n"))}</p>`;
  const tile = (id, title, body) => `<section class="tile rubric-card" aria-labelledby="${id}">
<header class="tile-heading"><h3 id="${id}">${renderRubricText(title)}</h3></header>
${body}
</section>`;
  const preamble = trimTrailingBlanks(rubric.preamble);
  const cards = rubric.components.map((component, index) => {
    const body = component.fields
      ? component.fields.filter(([, values]) => values.length).map(([label, values]) => {
        const content = label === "Answer options" || label === "Error categories"
          ? `<ul>${values.map(value => `<li class="line">${renderRubricText(value)}</li>`).join("")}</ul>`
          : paragraph(values);
        return `<div class="rubric-field">${label ? `<h4>${label}</h4>` : ""}${content}</div>`;
      }).join("")
      : paragraph(trimTrailingBlanks(component.content));
    return tile(`component-${index + 1}`, componentTitle(component), body);
  }).join("");
  return `<h2 id="report-title" tabindex="-1" class="new-rubric-title">New rubric</h2>
${preamble.length ? tile("rubric-text", cards ? "Rubric notes" : "Rubric text", paragraph(preamble)) : ""}
${cards || (rubric.format === "json" ? "<p>This rubric has no criteria.</p>" : "")}
${reportCredit}`;
}

function componentTile(pair, index, collapseFields, fieldStates) {
  const { left, right } = pair;
  return renderTile(`component-${index + 1}`, componentTitle(right ?? left),
    left?.content, right?.content, left?.heading, right?.heading, left?.name !== right?.name,
    pairFields(left, right), collapseFields, fieldStates);
}

function renderReport(before, after, hideUnmodified = true, showMinimal = false, fieldStates, compact) {
  const original = typeof before === "string" ? parseRubric(before) : before;
  const updated = typeof after === "string" ? parseRubric(after) : after;
  if (original.error || updated.error) {
    return `<h2 id="report-title" tabindex="-1">Unable to compare rubrics</h2>
${original.error ? `<p>Original rubric. ${escapeHTML(original.error)}</p>` : ""}
${updated.error ? `<p>Updated rubric. ${escapeHTML(updated.error)}</p>` : ""}`;
  }
  const rubric = singleRubric(original, updated);
  if (rubric) return renderNewRubric(rubric);

  const components = compact?.pairs ?? pairComponents(original.components, updated.components);
  const totals = { modified: 0, added: 0, removed: 0, unchanged: compact?.unchanged ?? 0 };
  const tiles = components.map((pair, index) => {
    const { kind, html } = componentTile(pair, compact ? pair.index : index, hideUnmodified && showMinimal, fieldStates);
    totals[kind]++;
    return html;
  }).join("");
  const preamble = [...original.preamble, ...updated.preamble].some(line => line.trim())
    ? renderTile("outside-components", "Text outside components", original.preamble, updated.preamble).html
    : "";
  const summary = Object.entries(totals).map(([kind, count]) =>
    `<li class="badge ${kind}"><strong>${count}</strong> ${kind}</li>`).join("");
  const hasComponents = components.length || totals.unchanged;
  return `<h2 id="report-title" tabindex="-1">Component comparison</h2>
${compact ? '<p class="compact-note">Compact report: unchanged criteria are omitted. You can still expand fields within changed criteria.</p>' : ""}
${hasComponents || preamble ? `<div class="report-toolbar">
${hasComponents ? `<ul class="report-summary" aria-label="Component totals">${summary}</ul>` : ""}
<div class="report-options">
${compact ? '<input type="checkbox" name="hide-unchanged" checked hidden>' : `<label class="report-option"><input type="checkbox" name="hide-unchanged"${hideUnmodified ? " checked" : ""}> Hide unchanged rubrics</label>`}
<label class="report-option minimal-option"><input type="checkbox" name="show-minimal"${showMinimal ? " checked" : ""}>
<span class="collapse-label">Collapse to minimal changes</span>
<span class="expand-label">Expand rubric fields</span></label>
</div></div>` : ""}
${hasComponents ? tiles : original.format === "json" || updated.format === "json"
    ? "<p>No criteria to compare.</p>"
    : '<p>No numbered component headings found. Start each section with a number such as <code>1.</code> on one line and <code>Component: Accuracy</code> on the next.</p>'}
${hasComponents ? '<p class="no-component-changes">No modified, added, or removed components.</p>' : ""}
${preamble}
${reportCredit}`;
}

const reportStyles = `
.rubric-report{color:#162724;font:1rem/1.5 system-ui,sans-serif}
.rubric-report .report-credit{margin:0 0 12px;color:#526460;font-size:.85rem}
.rubric-report .report-credit a{color:#076348}
.rubric-report .report-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin:14px 0 22px}
.rubric-report .report-options{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px}
.rubric-report .report-option{display:flex;align-items:center;gap:8px;width:fit-content;margin:0;padding:0;border:0;font-size:.88rem;font-weight:650;cursor:pointer}
.rubric-report .report-option input{accent-color:#076348}
.rubric-report .minimal-option{position:relative;display:grid;padding:5px 10px;border:1px solid #9bada4;border-radius:8px;background:#fff;color:#076348;text-align:center}
.rubric-report :is(.minimal-option,.field-option) input{position:absolute;width:1px;height:1px;clip-path:inset(50%)}
.rubric-report .minimal-option span{grid-area:1/1}
.rubric-report .minimal-option:hover{background:#eef3ef}
.rubric-report :is(.minimal-option,.field-option):has(input:focus-visible){outline:2px solid #076348;outline-offset:2px}
.rubric-report:not(:has([name="hide-unchanged"]:checked)) .minimal-option,
.rubric-report .minimal-option:has(input:checked) .collapse-label,
.rubric-report .minimal-option:has(input:not(:checked)) .expand-label{visibility:hidden}
.rubric-report:has([name="hide-unchanged"]:checked) .tile[data-status="unchanged"]:not([aria-labelledby="outside-components"]),
.rubric-report:has([name="hide-unchanged"]:checked):has([name="show-minimal"]:checked) .unlabeled-field tr:has(> td.same),
.rubric-report tbody:has(> .field-heading [name="collapse-field"]:checked) tr:has(> td.same),
.rubric-report .no-component-changes{display:none}
.rubric-report:has([name="hide-unchanged"]:checked):not(:has(.tile[data-status]:not([data-status="unchanged"]):not([aria-labelledby="outside-components"]))) .no-component-changes{display:block}
.rubric-report h2{margin:0;font-size:1.65rem}
.rubric-report .report-summary{display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:0;list-style:none}
.rubric-report .badge{padding:4px 9px;border-radius:6px;font-size:.8rem;font-weight:650;text-transform:capitalize}
.rubric-report .badge strong{margin-inline-end:2px;font-variant-numeric:tabular-nums}
.rubric-report .added{background:#dcf5e6;color:#145235}
.rubric-report .removed{background:#fce5e5;color:#842b31}
.rubric-report .word-change{color:inherit;border-radius:2px}
.rubric-report .removed .word-change{background:#f5c3c7}
.rubric-report .added .word-change{background:#b2e7c6}
.rubric-report :is(.issue-fail,.issue-non-fail){color:#322722;border-radius:3px;box-decoration-break:clone}
.rubric-report .issue-fail{background:#f8cfd3}
.rubric-report .issue-non-fail{background:#ffedaa}
.rubric-report :is(.issue-fail,.issue-non-fail) .word-change{background:none;text-decoration:underline}
.rubric-report .modified{background:#fff0cc;color:#634500}
.rubric-report .unchanged{background:#e6eeea;color:#435751}
.rubric-report .tile{overflow:hidden;margin:0 0 24px;background:white;border:1px solid #9bada4;border-radius:12px}
.rubric-report .tile-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;background:#1d4035;color:white}
.rubric-report h3{margin:0;font-size:1.25rem;overflow-wrap:anywhere}
.rubric-report table{width:100%;border-collapse:collapse;table-layout:fixed}
.rubric-report th,.rubric-report td{padding:8px 12px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
.rubric-report th{width:50%;background:#f4f7f5;font-size:.85rem;border-top:1px solid #cddbd4}
.rubric-report .field-heading th{padding:10px 16px;background:#eef3ef;border-top:1px solid #cddbd4}
.rubric-report .field-option{position:relative;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0;border:0;cursor:pointer}
.rubric-report .field-option::after{content:"";width:7px;height:7px;margin-inline-end:4px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(225deg)}
.rubric-report .field-option:has(input:checked)::after{transform:rotate(45deg)}
.rubric-report th small{display:block;color:#526460;font-size:.82rem;font-weight:400}
.rubric-report td{border-top:1px solid #e0e8e3;font-size:.9rem}
.rubric-report :is(th,td) + :is(th,td){border-left:1px solid #cddbd4}
.rubric-report .gap{background:#f6f8f7}
.rubric-report .marker{margin-right:.4em;font-weight:800}
.rubric-report .line{white-space:pre-wrap}
.rubric-report .tile > p{padding:0 10px}
.rubric-report .new-rubric-title{margin-bottom:18px}
.rubric-report .rubric-card > p,.rubric-report .rubric-field{margin:0;padding:12px 16px;overflow-wrap:anywhere}
.rubric-report .rubric-field + .rubric-field{border-top:1px solid #e0e8e3}
.rubric-report :is(.rubric-field h4,.field-heading th){color:#354e44;font-size:.85rem;font-weight:700}
.rubric-report .rubric-field h4{margin:0 0 6px}
.rubric-report .rubric-field p,.rubric-report .rubric-field ul{margin:0}
.rubric-report .rubric-field ul{padding-inline-start:1.25em}
.rubric-report .rubric-field li + li{margin-top:6px}
`;

function syncRubricFields(event) {
  if (!event.target.matches('[name="hide-unchanged"], [name="show-minimal"]')) return;
  const report = event.currentTarget;
  const collapse = report.querySelector('[name="hide-unchanged"]').checked &&
    report.querySelector('[name="show-minimal"]').checked;
  for (const field of report.querySelectorAll('[name="collapse-field"]')) field.checked = collapse;
}

function standaloneReport(content) {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<title>Rubric Diff Report</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f8f5}
main{max-width:1100px;margin:auto;padding:24px 12px}
${reportStyles}
</style></head><body><main class="rubric-report">${content}</main>
<script nonce="${nonce}">document.querySelector(".rubric-report").addEventListener("change", ${syncRubricFields.toString()});</script>
</body></html>`;
}

// The versioned URL fragment holds the parsed rubric data, not the raw source
// JSON (which may contain metadata and other fields ignored by the report).
const sharePrefix = "#share=";
const maxShareBytes = 8 * 1024 * 1024;

function reportTitle(filename) {
  return filename.trim().replace(/\.html$/i, "").trim() || "Rubric-Diff-Report";
}

const sharedStrings = value => Array.isArray(value) && value.every(item => typeof item === "string");

function validSharedComponent(component) {
  return component &&
      [component.number, component.name, component.heading].every(value => typeof value === "string") &&
      (component.id === undefined || typeof component.id === "string") &&
      sharedStrings(component.content) &&
      (component.fields === undefined || (Array.isArray(component.fields) &&
        component.fields.every(field => Array.isArray(field) && field.length === 2 &&
          (field[0] === null || fieldLabels.includes(field[0])) && sharedStrings(field[1]))));
}

function validSharedRubric(rubric) {
  return rubric && ["blank", "text", "json"].includes(rubric.format) &&
    sharedStrings(rubric.preamble) && Array.isArray(rubric.components) &&
    rubric.components.every(validSharedComponent);
}

function validCompactReport(payload) {
  const compact = payload.compact;
  return !singleRubric(payload.before, payload.after) &&
    payload.before.components.length === 0 && payload.after.components.length === 0 &&
    payload.hideUnmodified && compact &&
    Number.isSafeInteger(compact.unchanged) && compact.unchanged >= 0 &&
    Array.isArray(compact.pairs) && compact.pairs.every((pair, i) =>
      pair && Number.isSafeInteger(pair.index) && pair.index >= 0 &&
      pair.index < compact.pairs.length + compact.unchanged &&
      (i === 0 || pair.index > compact.pairs[i - 1].index) &&
      (pair.left == null || validSharedComponent(pair.left)) &&
      (pair.right == null || validSharedComponent(pair.right)) &&
      (pair.left != null || pair.right != null));
}

function validSharePayload(payload) {
  return [1, 2].includes(payload?.version) && typeof payload.title === "string" && Boolean(payload.title.trim()) &&
    validSharedRubric(payload.before) && validSharedRubric(payload.after) &&
    (payload.before.format !== "blank" || payload.after.format !== "blank") &&
    typeof payload.hideUnmodified === "boolean" && typeof payload.showMinimal === "boolean" &&
    Array.isArray(payload.fieldStates) && payload.fieldStates.every(field =>
      Array.isArray(field) && field.length === 2 && typeof field[0] === "string" &&
      /^component-\d+-field-[0-3]$/.test(field[0]) && typeof field[1] === "boolean") &&
    (payload.version === 1 ? payload.compact === undefined : validCompactReport(payload));
}

function compactSharePayload(payload) {
  if (singleRubric(payload.before, payload.after)) return payload;
  const pairs = [];
  let unchanged = 0;
  for (const [index, pair] of pairComponents(payload.before.components, payload.after.components).entries()) {
    if (componentTile(pair, index).kind === "unchanged") unchanged++;
    else pairs.push({ index, left: pair.left, right: pair.right });
  }
  // Keep the original pairing and tile IDs so duplicate criteria, numbering,
  // and individual field settings don't change when opening the shared report.
  const included = new Set(pairs.map(pair => `component-${pair.index + 1}`));
  return {
    ...payload, version: 2, hideUnmodified: true, showMinimal: payload.hideUnmodified && payload.showMinimal,
    before: { ...payload.before, components: [] },
    after: { ...payload.after, components: [] },
    fieldStates: payload.fieldStates.filter(([id]) => included.has(id.replace(/-field-\d+$/, ""))),
    compact: { unchanged, pairs }
  };
}

async function encodeShare(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  if (bytes.length > maxShareBytes) throw new Error("Report is too large for a shareable link.");
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  // Work in chunks to avoid a call-stack overflow on large reports.
  let binary = "";
  for (let offset = 0; offset < compressed.length; offset += 8192) {
    binary += String.fromCharCode(...compressed.subarray(offset, offset + 8192));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function decodeShare(encoded) {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || encoded.length > Math.ceil(maxShareBytes * 1.5)) {
    throw new Error("Invalid or oversized report link.");
  }
  const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxShareBytes) throw new Error("Report is too large.");
      json += decoder.decode(value, { stream: true });
    }
    json += decoder.decode();
  } finally {
    await reader.cancel();
  }
  const payload = JSON.parse(json);
  if (!validSharePayload(payload)) throw new Error("Invalid or unsupported report link.");
  return payload;
}

function renderSharedReport(payload) {
  return renderReport(payload.before, payload.after, payload.hideUnmodified,
    payload.showMinimal, new Map(payload.fieldStates), payload.compact);
}

const form = document.querySelector("#comparison");
const original = document.querySelector("#original");
const updated = document.querySelector("#updated");
const downloadFilename = document.querySelector("#download-filename");
const status = document.querySelector("#status");
const results = document.querySelector("#results");
const viewButton = form.querySelector('[name="view"]');
const shareOutput = document.querySelector("#share-output");
const shareURL = document.querySelector("#share-url");
const shareWarning = document.querySelector("#share-warning");
const compactShareNote = document.querySelector("#compact-share-note");
const openShare = document.querySelector("#open-share");
const sharedHeading = document.querySelector("#shared-heading");
const sharedTitle = document.querySelector("#shared-title");
const sharedStatus = document.querySelector("#shared-status");
const editorIntro = document.querySelector(".intro");
const styles = document.createElement("style");
styles.textContent = reportStyles;
document.head.append(styles);

function readInputs() {
  return [original, updated].map(input => {
    const rubric = parseRubric(input.value);
    const feedback = document.querySelector(`#${input.id}-count`);
    const lineCount = rubric.format === "blank" ? 0 : lines(input.value).length;
    const criterionCount = rubric.components?.length;
    feedback.textContent = rubric.error ?? (rubric.format === "json"
      ? `JSON detected · ${criterionCount} ${criterionCount === 1 ? "criterion" : "criteria"}`
      : lineCount ? `Text · ${lineCount} ${lineCount === 1 ? "line" : "lines"}`
        : "Ready for text or JSON");
    feedback.classList.toggle("input-error", Boolean(rubric.error));
    if (rubric.error) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    return rubric;
  });
}

function updateControls() {
  const [before, after] = readInputs();
  const valid = !before.error && !after.error &&
    (before.format !== "blank" || after.format !== "blank");
  viewButton.textContent = valid && singleRubric(before, after) ? "View rubric" : "Compare rubrics";
  for (const button of form.querySelectorAll("button")) {
    button.disabled = !valid;
  }
  form.querySelector('[name="compact-share"]').disabled = !valid || Boolean(singleRubric(before, after));
  status.textContent = "";
  results.hidden = true;
  clearShare();
}

let shareGeneration = 0;
function clearShare() {
  shareGeneration++;
  if (!shareOutput.hidden || status.textContent === "Creating shareable link…") status.textContent = "";
  shareOutput.hidden = true;
  shareURL.value = "";
  openShare.removeAttribute("href");
}

async function copyShare() {
  const generation = shareGeneration;
  try {
    await navigator.clipboard.writeText(shareURL.value);
    if (generation !== shareGeneration) return;
    status.textContent = "Shareable link copied. Paste it into your Google Doc.";
  } catch {
    if (generation !== shareGeneration) return;
    shareURL.focus();
    shareURL.select();
    status.textContent = "Shareable link ready. Copy the selected link with your keyboard.";
  }
}

original.addEventListener("input", updateControls);
updated.addEventListener("input", updateControls);
downloadFilename.addEventListener("input", clearShare);
document.querySelector("#copy-share").addEventListener("click", copyShare);
results.addEventListener("change", syncRubricFields);
results.addEventListener("change", clearShare);
form.addEventListener("submit", async event => {
  event.preventDefault();
  const [before, after] = readInputs();
  if (before.error || after.error) {
    (before.error ? original : updated).focus();
    return;
  }
  if (before.format === "blank" && after.format === "blank") return;
  const hideUnmodified = results.hidden ? true : results.querySelector('[name="hide-unchanged"]')?.checked ?? true;
  const showMinimal = results.hidden ? false : results.querySelector('[name="show-minimal"]')?.checked ?? false;
  const fieldStates = results.hidden ? undefined : new Map(
    Array.from(results.querySelectorAll('[name="collapse-field"]'), field => [field.id, field.checked])
  );
  if (["share", "compact-share"].includes(event.submitter?.name)) {
    clearShare();
    const generation = shareGeneration;
    status.textContent = "Creating shareable link…";
    try {
      const payload = {
        version: 1, title: reportTitle(downloadFilename.value || downloadFilename.placeholder),
        before, after, hideUnmodified, showMinimal, fieldStates: Array.from(fieldStates ?? [])
      };
      const compact = event.submitter.name === "compact-share";
      const encoded = await encodeShare(compact ? compactSharePayload(payload) : payload);
      if (generation !== shareGeneration) return;
      const url = new URL(window.location.href);
      url.hash = sharePrefix + encoded;
      shareURL.value = url.href;
      openShare.href = url.href;
      shareWarning.hidden = url.href.length <= 8000;
      compactShareNote.hidden = !compact;
      shareOutput.hidden = false;
      await copyShare();
    } catch {
      if (generation === shareGeneration) {
        status.textContent = "Unable to create a shareable link. Try a smaller report or download the HTML.";
      }
    }
    return;
  }
  const content = renderReport(before, after, hideUnmodified, showMinimal, fieldStates);
  if (event.submitter?.name !== "download") {
    results.innerHTML = content;
    results.hidden = false;
    results.querySelector("h2").focus({ preventScroll: true });
    results.scrollIntoView();
    status.textContent = singleRubric(before, after) ? "Rubric displayed." : "Component comparison updated.";
    return;
  }
  const file = new Blob([standaloneReport(content)], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  const filename = downloadFilename.value.trim() || downloadFilename.placeholder;
  link.download = /\.html$/i.test(filename) ? filename : `${filename}.html`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  status.textContent = "HTML download requested.";
});

async function loadSharedReport() {
  const shared = window.location.hash.startsWith(sharePrefix);
  if (!shared) {
    editorIntro.hidden = false;
    form.hidden = false;
    sharedHeading.hidden = true;
    document.title = "Rubric Diff Report";
    updateControls();
    return;
  }
  editorIntro.hidden = true;
  form.hidden = true;
  results.hidden = true;
  sharedHeading.hidden = false;
  sharedTitle.textContent = "Shared rubric report";
  sharedStatus.textContent = "Opening report…";
  const hash = window.location.hash;
  try {
    const payload = await decodeShare(hash.slice(sharePrefix.length));
    if (window.location.hash !== hash) return;
    sharedTitle.textContent = payload.title;
    document.title = `${payload.title} | Rubric Diff Report`;
    results.innerHTML = renderSharedReport(payload);
    results.hidden = false;
    sharedStatus.textContent = "";
  } catch {
    if (window.location.hash !== hash) return;
    sharedStatus.textContent = "This report link could not be opened. It may be incomplete, invalid, or unsupported by this browser.";
  }
}

window.addEventListener("hashchange", loadSharedReport);
loadSharedReport();
