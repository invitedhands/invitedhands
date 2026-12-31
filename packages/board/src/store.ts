import type { SqlDriver } from './driver.ts';
import * as answers from './store/answers.ts';
import * as askers from './store/askers.ts';
import * as beingRead from './store/being-read.ts';
import * as claims from './store/claims.ts';
import { Db } from './store/db.ts';
import * as decisions from './store/decisions.ts';
import * as finding from './store/finding.ts';
import * as grants from './store/grants.ts';
import * as handedIn from './store/handed-in.ts';
import * as known from './store/known.ts';
import * as lists from './store/lists.ts';
import * as named from './store/named.ts';
import * as offers from './store/offers.ts';
import * as olderState from './store/older-state.ts';
import * as openings from './store/openings.ts';
import * as operator from './store/operator.ts';
import * as people from './store/people.ts';
import * as peopleFirst from './store/people-first.ts';
import * as plans from './store/plans.ts';
import * as projects from './store/projects.ts';
import * as record from './store/record.ts';
import * as release from './store/release.ts';
import * as upkeep from './store/upkeep.ts';
import * as versions from './store/versions.ts';

/**
 * Everything that the service may ask of the store. Each call is one step: it reads, decides and writes without waiting
 * for anything, so two people who ask at the same moment never get the same job. What a call does stands in the file of
 * its topic in `store/`.
 */
export const STORE = {
  // Who asks for help, so that every person has the same chance however many projects they add
  noteAsker: askers.noteAsker,

  // People and their computers: connecting, leaving, and being kept out
  deviceKey: people.deviceKey,
  startEnrolment: people.startEnrolment,
  startLooking: people.startLooking,
  enroll: people.enroll,
  exportDevice: people.exportDevice,
  removeDevice: people.removeDevice,
  revokeOwner: people.revokeOwner,
  unblockOwner: people.unblockOwner,
  revokeDevice: people.revokeDevice,

  // Who is known here and who is new
  projectToLookAt: known.projectToLookAt,
  helpedIn: known.helpedIn,

  // Projects that ask for help, and what was read about them at GitHub
  repositoryList: projects.repositoryList,
  prepareRegistration: projects.prepareRegistration,
  refuseRegistration: projects.refuseRegistration,
  namesToLookUp: named.namesToLookUp,
  nextSearch: finding.nextSearch,
  notKnownYet: finding.notKnownYet,
  lookedFor: finding.lookedFor,
  couldNotLook: finding.couldNotLook,
  saveRepository: projects.saveRepository,
  refreshRepository: projects.refreshRepository,
  takeStaleRepositories: projects.takeStaleRepositories,
  openPullRequests: projects.openPullRequests,
  recordStates: projects.recordStates,
  backOff: projects.backOff,

  // What only the operator can do
  switches: operator.switches,
  setSwitches: operator.setSwitches,
  blockRepository: operator.blockRepository,
  projectsToLookAt: operator.projectsToLookAt,
  metrics: operator.metrics,
  timerRan: operator.timerRan,

  // Going back to an older state of the whole database, see `older-state.ts`
  openNotes: olderState.openNotes,
  keepNotes: olderState.keepNotes,
  areNotesOpen: olderState.areNotesOpen,
  holdOlderState: olderState.holdOlderState,
  leaveAgain: people.leaveAgain,

  // What somebody who asks for work gets. Nothing is handed out here, see `grants.ts`
  planClaim: claims.planClaim,

  // New work that could be started, project by project
  contributor: offers.contributor,

  // Notes that something is being read from GitHub, before anybody reads it, and what was found
  takeIssue: beingRead.takeIssue,
  leaveIssue: beingRead.leaveIssue,
  takePullRequest: beingRead.takePullRequest,
  leavePullRequest: beingRead.leavePullRequest,
  refusePullRequest: beingRead.refusePullRequest,
  startPolicy: beingRead.startPolicy,
  finishPolicy: beingRead.finishPolicy,
  countRequests: beingRead.countRequests,

  // People go first: whoever writes under an issue that they want to do it themselves keeps volunteers away
  noteSpokenFor: peopleFirst.noteSpokenFor,
  giveWay: peopleFirst.giveWay,

  // Handing out: from here on one person holds one job
  grantImplementation: grants.grantImplementation,
  acceptPullRequest: grants.acceptPullRequest,
  grantVersion: grants.grantVersion,
  grantReview: grants.grantReview,

  // What comes back: changes, signed reviews, and jobs that somebody gave back
  renewLease: handedIn.renewLease,
  releaseLease: handedIn.releaseLease,
  leaseContext: handedIn.leaseContext,
  registerCandidate: handedIn.registerCandidate,
  recordAttestation: handedIn.recordAttestation,

  // What the reviews together mean, and the state of a task for the people who worked on it
  material: decisions.material,
  applyDecision: decisions.applyDecision,
  cancelTask: decisions.cancelTask,
  markChecked: decisions.markChecked,
  askToConfirm: decisions.askToConfirm,
  repeatReviews: decisions.repeatReviews,
  taskStatus: decisions.taskStatus,

  // What somebody of a project says about a change that went back, and what only they can read about it
  whoAnswers: answers.whoAnswers,
  answerChange: answers.answerChange,
  unfinished: answers.unfinished,

  // What the maintainer and everybody else can read
  privateNotes: lists.privateNotes,
  noteRead: lists.noteRead,
  report: lists.report,
  results: lists.results,
  preview: lists.preview,
  evidence: lists.evidence,

  // Plans for large work and their parts
  goal: plans.goal,
  planFor: plans.planFor,
  notePlan: plans.notePlan,

  // From the finished change to the pull request
  prepareRelease: release.prepareRelease,
  decideAgain: release.decideAgain,
  authorizeRelease: release.authorizeRelease,
  prepareSubmission: release.prepareSubmission,
  confirmPullRequest: release.confirmPullRequest,
  foundPullRequest: release.foundPullRequest,
  claimOpening: openings.claimOpening,
  closedByOpener: openings.closedByOpener,
  notSent: openings.notSent,

  // The public record, and the signed lines about versions of our own program
  recordDue: record.recordDue,
  recordEntries: record.recordEntries,
  addLine: record.addLine,
  takeBackLines: record.takeBackLines,
  recordLines: record.recordLines,
  recordAfter: record.recordAfter,
  recordEntry: record.recordEntry,
  finishedEntry: record.finishedEntry,
  versionList: versions.versionList,
  keepVersions: versions.keepVersions,

  // What runs without anybody asking: deadlines, deleting, looking at GitHub again
  cleanup: upkeep.cleanup,
  dueTasks: upkeep.dueTasks,
  webhook: upkeep.webhook,
} as const satisfies Record<string, (db: Db, ...rest: never[]) => unknown>;

type StoreMethod = keyof typeof STORE;
/** What a function takes after the database. */
type Rest<F> = F extends (db: Db, ...rest: infer R) => unknown ? R : never;

/** The store on one database. */
export type BoardStore = {
  [K in StoreMethod]: (...args: Rest<(typeof STORE)[K]>) => ReturnType<(typeof STORE)[K]>;
};

/** A new board opens no pull request before its operator says so, unless `releases` is true from the start. */
export function openStore(
  sql: SqlDriver,
  clock: () => number = Date.now,
  { releases = false }: { releases?: boolean } = {},
): BoardStore {
  const db = new Db(sql, clock, { work: true, releases });
  const bound = Object.entries(STORE).map(([name, run]) => [
    name,
    (...args: unknown[]) => (run as (db: Db, ...args: unknown[]) => unknown)(db, ...args),
  ]);
  return Object.fromEntries(bound) as BoardStore;
}
