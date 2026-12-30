/**
 * @superone/runtime/git — pure git helpers + process runner (no Electron).
 */

export { sanitizeGitRef, gitErrorMessage, isNotGitRepoError } from './sanitize-ref'
export { parseShortstat } from './shortstat'
export {
  countAddedLines,
  resetAddedLinesCache,
  addedLinesReadCount,
  readDirtyShortstat,
} from './added-lines'
export {
  parseWorktreePorcelain,
  type WorktreePorcelainEntry,
} from './worktree-porcelain'
export { gitRun, type GitRunOptions } from './run'
export { parseGitHeadContent, readGitHeadBranch } from './head'
export { withRepoLock } from './repo-lock'
export {
  GIT_READ_OPTS,
  worktreeGit,
  samePath,
  resolveMainWorktreeDir,
  carryUncommittedChanges,
  activateWorktree,
  rollbackCollabWorktree,
  removeWorktree,
  handoffPreview,
  handoffToMain,
  assignBranch,
  type WorktreeGit,
  type ActivateWorktreeInput,
  type ActivateWorktreeResult,
  type AssignBranchResult,
  type HandoffResult,
  type HandoffPreview,
} from './worktree-ops'
export { WORKTREE_CONFIG_FILE, readWorktreeConfig, type WorktreeConfig } from './worktree-config'
export {
  applyIncomingBranch,
  branchRelations,
  checkoutHolding,
  exportBranchBundle,
  readBranchTips,
  readBranchTipsWithChanges,
  readBundleHaves,
  readAncestryPage,
  presentCommits,
  newestHave,
  findCommonAncestor,
  ANCESTRY_PAGE,
  MAX_ANCESTRY_PAGES,
  validObjectIds,
  type IncomingBranchInput,
} from './branch-bundle'
export { discardUpload, uploadedBundlePath, writeBundleChunk, MAX_BUNDLE_UPLOAD_BYTES } from './bundle-upload'
export { fetchRemoteCommands, isGitRemoteName } from './fetch'
export { MAX_REMOTE_BRANCHES, readGitRemotes, readRemoteBranches, type GitRemote, type RemoteBranchTip } from './remote-branches'
export { checkoutExistingBranch, localBranchList, localBranchNames, readLocalBranchNames } from './branch-refs'
export type { LocalBranchList } from './branch-refs'
export {
  filterRankGitMentionRefs,
  getGitHubRefStates,
  gitMentionRefsFailure,
  listGitMentionRefs,
  parseGitHubOwnerRepo,
  probeGitMentionCapabilities,
  rankGitMentionRefs,
  scanGitMentionRefs,
  type GitHubRefStateInput,
  type GitMentionRunner,
  type GitMentionRunners,
  type GitMentionScanKind,
} from './mention-refs'
export { ghRun, isGhMissingError } from './gh-run'
export {
  resolveMainDirFromCommonDir,
  planNewWorktreePaths,
  allocateWorktreePath,
  worktreeAddArgs,
  recordedBranchForMode,
  parseNumstat,
  worktreeInfoFromPorcelain,
  checkedOutBranchesFromPorcelain,
  resolveExistingWorktreeLaunch,
} from './worktree-plan'
export {
  parseGitStatusLine,
  parseGitStatusOutput,
  parseGitStatusFiles,
  normalizeGitPath,
  resolveEntryStatusPair,
  dirStatusPair,
  worstChildPair,
  isPairIgnored,
  isUnderDirSet,
  IGNORED_PAIR,
  UNTRACKED_PAIR,
  EMPTY_PAIR,
  GIT_STATUS_PRIORITY,
  GIT_TREE_STATUS_ARGS,
  type GitStatusPair,
  type ParsedGitStatusLine,
  type ParsedGitStatus,
  type ParsedGitStatusFile,
} from './status-utils'
