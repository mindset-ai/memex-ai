// Barrel for the rebuilt e2e foundation (spec-172). Journey authors import the
// `test`/`expect` fixtures and URL helpers from here, plus any seed helpers.

export {
  test,
  expect,
  tenantPath,
  bareUrl,
  gotoSpecsBoard,
  switchToEditing,
  sendChat,
  DEV_EMAIL,
  DEV_NAME,
  type TestResources,
} from "./fixtures.js";

export {
  getPersonalMemexByEmail,
  ensureUser,
  setUserName,
  setUserAvatar,
  clearUserName,
  setIdentityConfirmed,
  clearUserSpecs,
  seedSpecInMemex,
  seedVersionCut,
  deleteDoc,
  clearOrgMemberships,
  cleanup,
  markEmailVerified,
  seedOrg,
  setOrgBilling,
  addOrgMember,
  addOrgDomain,
  createInvite,
  createDomainVerification,
  verifyDomain,
  resolveMemexId,
  seedOpenDecision,
  seedAc,
  seedIssue,
  seedTestEvent,
  seedEmissionKey,
  seedTask,
  signupWithToken,
  issueVerificationToken,
  readUsageEvents,
  seedAssignee,
  setMemexVisibility,
  setFeaturedDemo,
  seedActivityRow,
  disableMember,
  type PersonalMemex,
  type SeededOrg,
  setNewExperience,
  makeDormant,
} from "./seed.js";

export { emitAcEvents, installAcEmission } from "./emit-ac.js";

export { viewPhase, buildItem, openBuildItem, chooseSpecAction, moveSpecForward } from "./spec-page.js";
