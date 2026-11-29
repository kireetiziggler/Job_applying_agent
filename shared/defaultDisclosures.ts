import type { GeneratedAnswerItem, QuestionBankItem } from './types.ts';

export type AutoNoDisclosureRuleId =
  | 'relatives_in_company'
  | 'parents_in_government'
  | 'disability_status';

export interface AutoNoDisclosureRule {
  id: AutoNoDisclosureRuleId;
  faqId: string;
  label: string;
  defaultQuestion: string;
  defaultAnswer: 'No';
  category: string;
  contextTag: string;
  rationale: string;
  patterns: RegExp[];
}

export const AUTO_NO_DISCLOSURE_RULES: AutoNoDisclosureRule[] = [
  {
    id: 'relatives_in_company',
    faqId: 'faq-21',
    label: 'Relatives Working in Company',
    defaultQuestion: 'Do you have any relatives or family members currently working in this company?',
    defaultAnswer: 'No',
    category: 'Disclosures & Declarations',
    contextTag: 'Conflict of Interest',
    rationale:
      'Auto-selected "No" per your default disclosure preference for relatives or family members working at the hiring company. You can edit this answer anytime.',
    patterns: [
      /\b(relative|relatives|family\s+member|family\s+members|immediate\s+family|close\s+relative|blood\s+relative|spouse|sibling|kin)\b[\s\S]{0,80}\b(work|working|employed|employee|employees|staff|currently|company|organi[sz]ation|firm|here|with\s+us|our\s+company|this\s+company|subsidiary|affiliate)\b/i,
      /\b(work|working|employed|employee|employees|related\s+to)\b[\s\S]{0,80}\b(relative|relatives|family\s+member|family\s+members|immediate\s+family|spouse|sibling)\b/i,
      /\b(related\s+to\s+any\s+(current|existing)?\s*(employee|employees|staff|director|officer|executive|board\s+member))\b/i,
      /\b(friends?\s+or\s+relatives?\s+(working|employed))\b/i,
    ],
  },
  {
    id: 'parents_in_government',
    faqId: 'faq-22',
    label: 'Parents / Family Working in Government',
    defaultQuestion: 'Are your parents or any immediate family members working in the government?',
    defaultAnswer: 'No',
    category: 'Disclosures & Declarations',
    contextTag: 'Government Disclosure',
    rationale:
      'Auto-selected "No" per your default disclosure preference for parents or family members working in government or public office. You can edit this answer anytime.',
    patterns: [
      /\b(parent|parents|father|mother|family\s+member|family\s+members|immediate\s+family|relative|relatives|spouse)\b[\s\S]{0,80}\b(government|govt\.?|public\s+sector|public\s+office|civil\s+service|psu|ministry|state\s+government|central\s+government|government\s+official|government\s+employee|public\s+servant|politically\s+exposed)\b/i,
      /\b(government|govt\.?|public\s+sector|public\s+office|civil\s+service|psu)\b[\s\S]{0,80}\b(parent|parents|father|mother|family\s+member|family\s+members|immediate\s+family|relative|relatives)\b/i,
      /\bpolitically\s+exposed\s+person\b/i,
    ],
  },
  {
    id: 'disability_status',
    faqId: 'faq-23',
    label: 'Disability Disclosure',
    defaultQuestion: 'Do you have any disability?',
    defaultAnswer: 'No',
    category: 'Disclosures & Declarations',
    contextTag: 'Equal Opportunity',
    rationale:
      'Auto-selected "No" per your default disclosure preference for disability status questions. You can edit this answer anytime.',
    patterns: [
      /\b(disability|disabilities|differently[\s-]?abled|person\s+with\s+(a\s+)?disability|pwd\s+status|persons?\s+with\s+disabilities|handicapped?|physical\s+impairment|mental\s+impairment)\b/i,
      /\b(do\s+you\s+have|are\s+you|identify\s+as)\b[\s\S]{0,40}\b(disabled|pwd)\b/i,
    ],
  },
];

export interface AutoNoMatchResult {
  ruleId: AutoNoDisclosureRuleId;
  faqId: string;
  label: string;
  defaultAnswer: 'No';
  rationale: string;
}

/**
 * Checks whether a job application screening question asks about relatives working
 * in the company, parents/family working in government, or disability status.
 */
export function matchAutoNoDisclosureQuestion(question: string): AutoNoMatchResult | null {
  const clean = (question || '').trim();
  if (!clean) return null;

  for (const rule of AUTO_NO_DISCLOSURE_RULES) {
    if (rule.patterns.some((re) => re.test(clean))) {
      return {
        ruleId: rule.id,
        faqId: rule.faqId,
        label: rule.label,
        defaultAnswer: rule.defaultAnswer,
        rationale: rule.rationale,
      };
    }
  }
  return null;
}

/**
 * Resolves the answer for a disclosure question: respects any explicit user-approved
 * answer from their Question Bank first, and otherwise automatically defaults to "No".
 */
export function resolveAutoNoDisclosureAnswer(
  question: string,
  approvedQuestions?: Array<Pick<QuestionBankItem, 'id' | 'question' | 'answer' | 'status'>>
): {
  answer: string;
  ruleId: AutoNoDisclosureRuleId;
  rationale: string;
  sourceQuestionId?: string;
  fromUserOverride: boolean;
} | null {
  const match = matchAutoNoDisclosureQuestion(question);
  if (!match) return null;

  if (approvedQuestions && approvedQuestions.length > 0) {
    const userItem = approvedQuestions.find(
      (q) =>
        q.status === 'approved' &&
        q.answer.trim().length > 0 &&
        (q.id === match.faqId || matchAutoNoDisclosureQuestion(q.question)?.ruleId === match.ruleId)
    );
    if (userItem) {
      return {
        answer: userItem.answer.trim(),
        ruleId: match.ruleId,
        rationale: match.rationale,
        sourceQuestionId: userItem.id,
        fromUserOverride: userItem.answer.trim().toLowerCase() !== 'no',
      };
    }
  }

  return {
    answer: match.defaultAnswer,
    ruleId: match.ruleId,
    rationale: match.rationale,
    sourceQuestionId: match.faqId,
    fromUserOverride: false,
  };
}

/**
 * Post-processes an AI-prepared application pack so any screening question asking
 * about relatives in the company, parents in government, or disability is automatically
 * resolved to "No" (or the user's saved Question Bank override) and never blocks submission.
 */
export function applyAutoNoDisclosureDefaultsToPackage(
  screeningAnswers: GeneratedAnswerItem[],
  missingFields: string[],
  approvedQuestions?: Array<Pick<QuestionBankItem, 'id' | 'question' | 'answer' | 'status'>>
): {
  screeningAnswers: GeneratedAnswerItem[];
  missingFields: string[];
} {
  const updatedAnswers: GeneratedAnswerItem[] = screeningAnswers.map((item) => {
    const resolved = resolveAutoNoDisclosureAnswer(item.question, approvedQuestions);
    if (!resolved) return item;

    if (item.status === 'needs_user_input' || !item.answer.trim()) {
      return {
        ...item,
        answer: resolved.answer,
        status: 'verified',
        sourceQuestionId: item.sourceQuestionId || resolved.sourceQuestionId,
      };
    }
    return item;
  });

  const remainingMissing: string[] = [];
  for (const field of missingFields) {
    const resolved = resolveAutoNoDisclosureAnswer(field, approvedQuestions);
    if (resolved) {
      // If not already represented in screeningAnswers, add the verified auto-"No" answer
      const alreadyPresent = updatedAnswers.some(
        (a) => matchAutoNoDisclosureQuestion(a.question)?.ruleId === resolved.ruleId
      );
      if (!alreadyPresent) {
        updatedAnswers.push({
          question: field,
          answer: resolved.answer,
          status: 'verified',
          sourceQuestionId: resolved.sourceQuestionId,
        });
      }
      continue;
    }
    remainingMissing.push(field);
  }

  return {
    screeningAnswers: updatedAnswers,
    missingFields: remainingMissing,
  };
}
