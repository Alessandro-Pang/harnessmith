/**
 * Bounded narrative body for structured finding/experience candidates. The
 * section layout mirrors the global shared writer (结论/理由/应用/证据/来源) so
 * original evidence and source refs stay traceable in the Markdown body as
 * well as in `memory_sources`. Parsing is only used to merge prior sections on
 * a source-update; it never rewrites unrelated documents.
 */
export interface CandidateBodySections {
  conclusion: string;
  rationale?: string;
  application?: string;
  evidence: string[];
  sourceRefs: string[];
}

/**
 * Narrative fields are embedded verbatim under `# ` section headings, so a line
 * that itself starts with `# ` would inject or override a section and make
 * parse lose real evidence on the next merge. Reject the heading shape with a
 * stable code instead of silently re-encoding the author's text; evidence and
 * sourceRefs are already bounded single lines, so only narrative needs this gate.
 */
function assertNarrativeSections(sections: CandidateBodySections): void {
  const fields: Array<[string, string | undefined]> = [
    ['conclusion', sections.conclusion],
    ['rationale', sections.rationale],
    ['application', sections.application],
  ];
  for (const [field, value] of fields) {
    if (value?.split(/\r\n|\r|\n/u).some((line) => /^# /u.test(line))) {
      throw Object.assign(
        new Error(`Capture body ${field} must not contain heading-shaped "# " lines`),
        { code: 'narrative-section-injection' },
      );
    }
  }
}

export function renderCandidateBody(sections: CandidateBodySections): string {
  assertNarrativeSections(sections);
  const parts = [
    `# 结论\n\n${sections.conclusion.trim()}`,
    ...(sections.rationale?.trim() ? [`# 理由\n\n${sections.rationale.trim()}`] : []),
    ...(sections.application?.trim() ? [`# 应用\n\n${sections.application.trim()}`] : []),
    `# 证据\n\n${sections.evidence.map((item) => `- ${item.trim()}`).join('\n')}`,
    `# 来源\n\n${sections.sourceRefs.map((ref) => `- ${ref.trim()}`).join('\n')}`,
  ];
  return `${parts.join('\n\n')}\n`;
}

function sectionContent(body: string, heading: string): string | undefined {
  const match = body.match(new RegExp(`(?:^|\\n)# ${heading}\\n\\n([\\s\\S]*?)(?=\\n# |$)`, 'u'));
  const content = match?.[1]?.trim();
  return content ? content : undefined;
}

function listItems(section: string | undefined): string[] {
  if (!section) return [];
  return section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter((item) => item.length > 0);
}

/** Extract the structured sections from a capture-written body (merge input). */
export function parseCandidateBody(body: string): CandidateBodySections {
  const rationale = sectionContent(body, '理由');
  const application = sectionContent(body, '应用');
  return {
    conclusion: sectionContent(body, '结论') ?? '',
    ...(rationale === undefined ? {} : { rationale }),
    ...(application === undefined ? {} : { application }),
    evidence: listItems(sectionContent(body, '证据')),
    sourceRefs: listItems(sectionContent(body, '来源')),
  };
}
