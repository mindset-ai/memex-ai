// spec-669 dec-8 (ac-30): every info note in one place. Each says what the concept is and
// what the person does versus their agent, in two short paragraphs at most. The Spec
// page's notes (decisions … activity) moved here unchanged from spec-page/SectionInfo.

export type InfoTopic =
  | 'decisions'
  | 'criteria'
  | 'tasks'
  | 'issues'
  | 'activity'
  | 'specs'
  | 'standards'
  | 'inbox-drift'
  | 'inbox-issues'
  | 'drift-map'
  | 'milestones'
  | 'skills'
  | 'insights';

export interface InfoNote {
  title: string;
  body: string[];
}

export const INFO_NOTES: Record<InfoTopic, InfoNote> = {
  decisions: {
    title: 'What decisions are',
    body: [
      'The key choices this Spec depends on. Each sets out the options and what each one costs, and you make the call.',
      'Every decision has to be made before the Spec can move to Build. Your agent finds them, recommends an option with its reasons, and records what you choose.',
    ],
  },
  criteria: {
    title: 'What acceptance criteria are',
    body: [
      'The definition of done: what has to be true for this Spec to be finished.',
      'Each criterion is proved by an automated test tagged with its handle (ac-1, ac-2…), so its status here updates by itself as the tests run.',
    ],
  },
  tasks: {
    title: 'What tasks are',
    body: [
      'The pieces of work the Spec is built in. Your agent creates them when the Spec moves to Build; you do not add them yourself.',
      'Each task names the criteria it serves, and your agent marks it done only when its tests pass.',
    ],
  },
  issues: {
    title: 'What issues are',
    body: [
      'Problems found while building or verifying the Spec: a bug, or something left to do. Your agent files them as it tests the work.',
      'Each open issue needs fixing, or deciding about, before the Spec can be signed off as done.',
    ],
  },
  activity: {
    title: 'What activity shows',
    body: ['Everything that has happened on this Spec, newest first: who changed what and when, whether a person or their agent.'],
  },
  specs: {
    title: 'What Specs are',
    body: [
      'A Spec is one piece of work, written down before it is built: what it is for, the decisions it depends on, and the criteria that say when it is done.',
      'You describe what you want and make the decisions. Your coding agent writes the Spec with you, builds it task by task, and keeps it current as the code changes.',
    ],
  },
  standards: {
    title: 'What Standards are',
    body: [
      'The rules this codebase follows, each made of short clauses that say one thing. Your coding agent reads the ones that apply before it changes code.',
      'You decide what the rules are. To add or change one, ask your coding agent: it reads the rule and the code, then proposes the change for review.',
    ],
  },
  'inbox-drift': {
    title: 'What drift is',
    body: [
      'Places where the code and what was agreed no longer match: a drift report (the code has moved away from a Standard), a rule change (a new wording proposed for a Standard) or a criterion change (a Spec’s criterion should say something new).',
      'You choose the outcome; your coding agent does the work. The button on a row copies one line for your coding agent, which checks the code and then updates the rule, or creates a Spec to bring the code back in line.',
    ],
  },
  'inbox-issues': {
    title: 'What issues are',
    body: [
      'Bugs and to-dos raised on this Memex’s Specs, most often by an agent while it builds or tests the work.',
      'You decide which to fix and when; your coding agent does the fixing and closes the issue once its test passes.',
    ],
  },
  'drift-map': {
    title: 'What the Drift map shows',
    body: [
      'Every Standard, grouped by the disciplines it governs, with what is waiting against each: drift reports and rule changes.',
      'Use it to see where the codebase is drifting. Each item opens in the Inbox, where your coding agent resolves it.',
    ],
  },
  milestones: {
    title: 'What milestones are',
    body: [
      'A milestone groups the Specs that together deliver one outcome, in priority order, so you can see how close it is.',
      'You set the outcome and the order. The Specs in it move forward as your agent builds them.',
    ],
  },
  skills: {
    title: 'What skills are',
    body: [
      'Reusable instructions a coding agent loads when a task matches them, such as how to release or how to review a change.',
      'Write one once, yourself or with your agent, and every agent connected to this Memex can use it.',
    ],
  },
  insights: {
    title: 'What insights show',
    body: [
      'How work moves through this Memex: Specs by phase and over time, criteria proved by tests, and who is doing the work.',
      'It changes nothing. It is drawn from what you and your agents have already done.',
    ],
  },
};
