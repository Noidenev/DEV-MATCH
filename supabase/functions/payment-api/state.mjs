import {matchingAmount, requireCondition} from './midtrans.mjs';

const now = () => new Date().toISOString();
export const emptyState = () => ({room: null, payments: [], ledger: [], events: []});
export const terminal = status => ['PAID', 'EXPIRED', 'FAILED', 'CANCELLED'].includes(status);
const clientActions = new Set([
  'accept', 'decline', 'revision', 'approve', 'approve-progress', 'request-progress-update', 'accept-result',
  'cancel', 'dispute'
]);
const developerActions = new Set([
  'propose', 'progress', 'deliver', 'handover', 'verify-payout',
  'complete-payout', 'dispute'
]);
const DAY_MS = 24 * 60 * 60 * 1000;
const progressFileTypes = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime', 'video/webm'
]);
const handoverFileTypes = new Map([
  ['.zip', new Set(['application/zip', 'application/x-zip-compressed'])],
  ['.7z', new Set(['application/x-7z-compressed'])],
  ['.rar', new Set(['application/vnd.rar', 'application/x-rar-compressed'])],
  ['.tar', new Set(['application/x-tar'])],
  ['.gz', new Set(['application/gzip', 'application/x-gzip'])],
  ['.tgz', new Set(['application/gzip', 'application/x-gzip'])],
  ['.pdf', new Set(['application/pdf'])],
  ['.doc', new Set(['application/msword'])],
  ['.docx', new Set(['application/vnd.openxmlformats-officedocument.wordprocessingml.document'])],
  ['.txt', new Set(['text/plain'])],
  ['.md', new Set(['text/markdown', 'text/plain'])]
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function agreementPaymentState(agreement) {
  const terms = agreement?.terms?.terms;
  const total = Number(agreement?.total_price);
  const dp = Number(agreement?.dp_amount);
  requireCondition(agreement?.id && terms && Number.isSafeInteger(total) && total > 0 &&
    Number.isSafeInteger(dp) && dp > 0 && dp <= total,
  'The project agreement is not valid for payment.', 409);
  const scopeItems = Array.isArray(terms.scope) ? terms.scope : [];
  const revisionCount = Number(terms.revisionCount);
  return {
    room: {
      proposal: {
        agreementId: agreement.id,
        createdAt: agreement.created_at || now(),
        name: terms.projectName,
        description: terms.description,
        scope: scopeItems.join('\n'),
        scopeItems,
        deliverables: scopeItems.join('\n'),
        revisions: terms.revisionNotes || `${revisionCount} free revision rounds`,
        revisionCount,
        revisionNotes: terms.revisionNotes || '',
        duration: terms.deadline,
        deadline: terms.deadline,
        total,
        dpPercent: Number(terms.dpPercent),
        dp,
        remaining: total - dp,
        status: 'ACCEPTED'
      },
      project: 'NOT_STARTED',
      escrow: 'AWAITING_DP',
      timelineVersion: 2,
      progress: [],
      progressReview: null,
      handover: null,
      releases: [],
      ratings: {client: null, developer: null},
      timeline: {
        agreementCreatedAt: agreement.created_at || now(),
        dpPaidAt: null,
        progressSubmittedAt: null,
        progressApprovedAt: null,
        dpReleasedAt: null,
        finalProofSharedAt: null,
        remainingPaidAt: null,
        handoverAt: null,
        resultAcceptedAt: null,
        autoAcceptedAt: null,
        problemReportedAt: null,
        ratings: {clientAt: null, developerAt: null}
      },
      revisionsUsed: 0
    },
    payments: [],
    ledger: [],
    events: []
  };
}

export function paymentSnapshot(state, role, checkoutConfigured) {
  let room = state.room;
  if (room?.timelineVersion === 2 && room.ratings) {
    const clientRatedAt = Date.parse(room.ratings.client?.at || '');
    const developerRatedAt = Date.parse(room.ratings.developer?.at || '');
    const bothRated = Number.isFinite(clientRatedAt) && Number.isFinite(developerRatedAt);
    const firstRatingAt = Math.min(
      Number.isFinite(clientRatedAt) ? clientRatedAt : Infinity,
      Number.isFinite(developerRatedAt) ? developerRatedAt : Infinity
    );
    const ratingsVisible = bothRated ||
      (Number.isFinite(firstRatingAt) && Date.now() - firstRatingAt >= 14 * DAY_MS);
    if (!ratingsVisible) {
      const visibleRatings = {...room.ratings};
      if (role === 'client') visibleRatings.developer = null;
      else if (role === 'developer') visibleRatings.client = null;
      else {
        visibleRatings.client = null;
        visibleRatings.developer = null;
      }
      room = {...room, ratings: visibleRatings};
    }
  }
  return {
    role, checkoutConfigured, room, ledger: state.ledger,
    payments: state.payments.map(({order_id, kind, amount, status, paid_at}) =>
      ({order_id, kind, amount, status, paid_at}))
  };
}

function text(value, label, limit = 2000) {
  requireCondition(typeof value === 'string' && value.trim() && value.trim().length <= limit,
    `${label} is required (maximum ${limit} characters).`, 400);
  return value.trim();
}

function deliveryLinks(value) {
  const links = text(value, 'Project result links').split(/\r?\n/).map(link => link.trim()).filter(Boolean);
  requireCondition(links.every(link => URL.canParse(link) && new URL(link).protocol === 'https:'),
    'Enter one HTTPS link per line.', 400);
  return links;
}

function progressFile(file, agreementId, actorId, type, maximumBytes) {
  requireCondition(file && typeof file === 'object' && !Array.isArray(file), 'Progress file is invalid.', 400);
  const prefix = `${agreementId}/${actorId}/`;
  const name = text(file.name, 'File name', 120);
  requireCondition(typeof file.path === 'string' && file.path.startsWith(prefix) &&
    /^[A-Za-z0-9._-]{1,180}$/.test(file.path.slice(prefix.length)),
  'Progress file path is invalid.', 400);
  requireCondition(progressFileTypes.has(file.type) && (type === 'video'
    ? file.type.startsWith('video/') : file.type.startsWith('image/')),
  'Progress file format is not supported.', 400);
  requireCondition(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= maximumBytes,
    'Progress file size is invalid.', 400);
  const result = {path: file.path, name, type: file.type, size: file.size};
  if (type === 'video') {
    requireCondition(Number.isFinite(file.durationSeconds) && file.durationSeconds > 0 &&
      file.durationSeconds <= 300, 'Videos must be no longer than 5 minutes.', 400);
    result.durationSeconds = Math.ceil(file.durationSeconds);
  }
  return result;
}

function handoverFile(file, agreementId, actorId) {
  requireCondition(file && typeof file === 'object' && !Array.isArray(file), 'Handover file is invalid.', 400);
  const prefix = `${agreementId}/${actorId}/`;
  const name = text(file.name, 'File name', 120);
  const storedName = typeof file.path === 'string' && file.path.startsWith(prefix)
    ? file.path.slice(prefix.length) : '';
  const generatedName = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-[A-Za-z0-9._-]{1,120}$/i.test(storedName);
  const legacyName = /^[A-Za-z0-9._-]{1,120}$/.test(storedName);
  requireCondition(generatedName || legacyName,
    'Handover file path is invalid.', 400);
  const extension = name.toLowerCase().match(/\.[^.]+$/)?.[0];
  const supportedTypes = handoverFileTypes.get(extension);
  requireCondition(supportedTypes?.has(file.type),
    'Handover file format is not supported.', 400);
  requireCondition(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 50 * 1024 * 1024,
    'Handover files must be no larger than 50 MB.', 400);
  return {path: file.path, name, type: file.type, size: file.size};
}

function handoverLink(value, label) {
  if (value === undefined || value === null || value === '') return '';
  requireCondition(typeof value === 'string' && value.trim().length <= 2048,
    `${label} is invalid.`, 400);
  const link = value.trim();
  requireCondition(URL.canParse(link) && new URL(link).protocol === 'https:',
    `${label} must use HTTPS.`, 400);
  return link;
}

function record(state, entry, amount, orderId = null) {
  if (!state.ledger.some(row => row.entry === entry)) {
    state.ledger.push({entry, amount, order_id: orderId, recorded_at: now()});
  }
}

function agreementRoom(room) {
  return Boolean(room?.proposal?.agreementId);
}

function stagedAgreement(room) {
  return agreementRoom(room) && room.timelineVersion === 2;
}

function ensureAgreementTimeline(room) {
  if (!stagedAgreement(room)) return;
  room.releases ||= [];
  room.ratings ||= {client: null, developer: null};
  room.timeline ||= {};
  const timeline = room.timeline;
  timeline.agreementCreatedAt ||= room.proposal.createdAt || null;
  timeline.dpPaidAt ||= null;
  if (!Object.hasOwn(timeline, 'progressSubmittedAt')) {
    timeline.progressSubmittedAt = room.progress?.[0]?.at || null;
  }
  timeline.progressApprovedAt ||= null;
  timeline.dpReleasedAt ||= null;
  timeline.finalProofSharedAt ||= room.delivery?.at || null;
  timeline.remainingPaidAt ||= null;
  timeline.handoverAt ||= room.handover?.at || null;
  timeline.resultAcceptedAt ||= room.result?.acceptedAt || null;
  timeline.autoAcceptedAt ||= room.result?.autoAcceptedAt || null;
  timeline.problemReportedAt ||= room.dispute?.at || null;
  timeline.ratings ||= {clientAt: null, developerAt: null};
  if (!room.progressReview && room.progress?.length && !room.delivery && !timeline.progressApprovedAt) {
    const submittedAt = room.progress[0].at;
    room.progressReview = {
      status: 'PENDING',
      submittedAt,
      deadlineAt: new Date(Date.parse(submittedAt) + 5 * DAY_MS).toISOString(),
      approvedAt: null,
      autoApproved: false
    };
  }
}

function addRelease(state, kind, amount, at) {
  const {room} = state;
  room.releases ||= [];
  if (room.releases.some(release => release.kind === kind)) return;
  room.releases.push({kind, amount, at});
  record(state, `${kind}_RELEASED`, amount);
}

function approveProgress(state, at, automatic = false) {
  const {room} = state;
  if (room.progressReview?.status !== 'PENDING' || room.dispute) return false;
  room.progressReview.status = automatic ? 'AUTO_APPROVED' : 'APPROVED';
  room.progressReview.approvedAt = at;
  room.progressReview.autoApproved = automatic;
  room.timeline.progressApprovedAt = at;
  room.timeline.dpReleasedAt = at;
  room.project = 'IN_PROGRESS';
  room.escrow = 'DP_RELEASED';
  addRelease(state, 'DP', room.proposal.dp, at);
  return true;
}

function acceptResult(state, at, automatic = false) {
  const {room} = state;
  if (room.handover?.status !== 'AWAITING_CLIENT' || room.dispute) return false;
  room.handover.status = automatic ? 'AUTO_ACCEPTED' : 'ACCEPTED';
  room.result = {acceptedAt: at, autoAcceptedAt: automatic ? at : null};
  room.timeline.resultAcceptedAt = at;
  room.timeline.autoAcceptedAt = automatic ? at : null;
  room.project = 'COMPLETED';
  room.escrow = 'RELEASED';
  addRelease(state, 'REMAINING', room.proposal.remaining, at);
  return true;
}

export function processDueTransitions(state, time = Date.now()) {
  const {room} = state;
  if (!stagedAgreement(room) || !room || room.dispute) return false;
  ensureAgreementTimeline(room);
  let changed = false;
  const progressDeadline = Date.parse(room.progressReview?.deadlineAt || '');
  if (room.progressReview?.status === 'PENDING' && Number.isFinite(progressDeadline) &&
      progressDeadline <= time) {
    changed = approveProgress(state, new Date(progressDeadline).toISOString(), true) || changed;
  }
  const handoverDeadline = Date.parse(room.handover?.deadlineAt || '');
  if (room.handover?.status === 'AWAITING_CLIENT' && Number.isFinite(handoverDeadline) &&
      handoverDeadline <= time) {
    changed = acceptResult(state, new Date(handoverDeadline).toISOString(), true) || changed;
  }
  return changed;
}

export function applyAction(state, role, {action, ...body}, actorId = null) {
  const permitted = role === 'reviewer' ? action === 'resolve-dispute'
    : (role === 'client' ? clientActions : developerActions).has(action);
  requireCondition(permitted, 'This action is not available for your account role.', 403);
  const {room} = state;
  if (action === 'propose') {
    requireCondition(!room || room.proposal.status === 'DECLINED', 'A proposal already exists for this project.');
    const {total, dpPercent} = body;
    requireCondition(Number.isInteger(total) && total >= 40000 && total <= 1000000000 &&
      [25, 50].includes(dpPercent), 'Enter a total between IDR 40,000 and IDR 1 billion, and choose a 25% or 50% DP.', 400);
    const dp = Math.ceil(total * dpPercent / 100);
    const proposal = {
      name: text(body.name, 'Project name', 120), description: text(body.description, 'Description'),
      scope: text(body.scope, 'Scope'), deliverables: text(body.deliverables, 'Deliverables'),
      revisions: text(body.revisions, 'Revision terms'), duration: text(body.duration, 'Duration', 120),
      total, dpPercent, dp, remaining: total - dp, status: 'PENDING'
    };
    state.room = {proposal, project: 'NOT_STARTED', escrow: 'AWAITING_DP', progress: []};
    return;
  }

  requireCondition(room, 'The proposal has not been created.', 404);
  const isAgreement = stagedAgreement(room);
  if (isAgreement) ensureAgreementTimeline(room);
  const disputed = room.dispute?.status === 'NEEDS_REVIEW';
  const alreadyAutoAccepted = isAgreement && action === 'accept-result' &&
    room.handover?.status === 'AUTO_ACCEPTED';
  requireCondition((disputed ? action === 'resolve-dispute' : action !== 'resolve-dispute') &&
    (!['COMPLETED', 'CANCELLED'].includes(room.project) ||
      alreadyAutoAccepted),
  'The project is closed or under dispute.');
  const accepted = room.proposal.status === 'ACCEPTED';
  const reviewing = room.project === 'AWAITING_CLIENT_APPROVAL' && !room.delivery?.approvedAt;

  switch (action) {
    case 'accept':
    case 'decline':
      requireCondition(room.proposal.status === 'PENDING', 'The proposal has already been reviewed.');
      room.proposal.status = action === 'accept' ? 'ACCEPTED' : 'DECLINED';
      break;
    case 'progress':
      requireCondition(['IN_PROGRESS', 'REVISION'].includes(room.project), 'Progress is available after the DP is verified.');
      if (isAgreement) {
        requireCondition(room.project === 'IN_PROGRESS' && room.escrow === 'DP_HELD' &&
          state.payments?.some(payment => payment.kind === 'DP' && payment.status === 'PAID'),
        'Progress is available after the DP is paid and the agreement is in progress.');
        requireCondition(room.progressReview?.status !== 'PENDING',
          'The previous progress update is still awaiting the Client’s review.');
        requireCondition(!room.timeline.progressSubmittedAt,
          'Progress for this stage has already been submitted.');
      }
      requireCondition(room.progress.length < 200,
        'You have reached the maximum number of progress updates for this project.');
      {
        const submittedAt = now();
        let progress;
        if (body.video !== undefined) {
          requireCondition(isAgreement && uuidPattern.test(actorId || ''),
            'File uploads are only available for agreements.', 400);
          const video = progressFile(body.video, room.proposal.agreementId, actorId, 'video', 50 * 1024 * 1024);
          const screenshots = body.screenshots || [];
          requireCondition(Array.isArray(screenshots) && screenshots.length <= 5,
            'You can upload up to 5 screenshots.', 400);
          const scopeItems = room.proposal.scopeItems || [];
          const scope = body.scope;
          requireCondition(Array.isArray(scope) && scope.length > 0 &&
            scope.length <= scopeItems.length && new Set(scope).size === scope.length &&
            scope.every(item => typeof item === 'string' && scopeItems.includes(item)),
          'Select at least one scope point from the agreement.', 400);
          progress = {
            title: video.name,
            notes: text(body.notes, 'Progress notes', 500),
            scope,
            video,
            screenshots: screenshots.map(file =>
              progressFile(file, room.proposal.agreementId, actorId, 'image', 5 * 1024 * 1024)),
            links: body.links ? deliveryLinks(body.links) : [],
            at: submittedAt
          };
        } else {
          progress = {
            title: text(body.title, 'Progress title', 120),
            notes: text(body.notes, 'Progress notes'),
            links: body.links ? deliveryLinks(body.links) : [],
            at: submittedAt
          };
        }
        room.progress.push(progress);
        if (isAgreement && !room.timeline.progressSubmittedAt) {
          room.progressReview = {
            status: 'PENDING',
            submittedAt,
            deadlineAt: new Date(Date.parse(submittedAt) + 5 * DAY_MS).toISOString(),
            approvedAt: null,
            autoApproved: false
          };
          room.timeline.progressSubmittedAt = submittedAt;
          room.project = 'AWAITING_PROGRESS_REVIEW';
        }
      }
      break;
    case 'approve-progress':
      if (isAgreement && role === 'client' && room.progressReview?.status === 'AUTO_APPROVED') return;
      requireCondition(isAgreement && role === 'client' &&
        room.progressReview?.status === 'PENDING', 'Progress is not awaiting approval.');
      requireCondition(approveProgress(state, now()), 'Progress could not be approved.');
      break;
    case 'request-progress-update':
      requireCondition(isAgreement && role === 'client' &&
        room.progressReview?.status === 'PENDING',         "Progress is not awaiting the Client's review.");
      room.progressReview = {
        ...room.progressReview,
        status: 'UPDATE_REQUESTED',
        requestReason: text(body.reason, 'Update request reason', 500),
        requestedAt: now()
      };
      room.timeline.progressSubmittedAt = null;
      room.project = 'IN_PROGRESS';
      break;
    case 'deliver':
      requireCondition(['IN_PROGRESS', 'REVISION'].includes(room.project), 'The project is not ready for final delivery.');
      if (isAgreement) {
        requireCondition(room.progressReview?.approvedAt, 'Progress must be approved before submitting the final video.');
      }
      if (isAgreement && body.video !== undefined) {
        const video = progressFile(body.video, room.proposal.agreementId, actorId, 'video', 50 * 1024 * 1024);
        requireCondition(video.path.split('/').at(-1).startsWith('final-'), 'The final video path is invalid.', 400);
        room.deliveredVideoPaths = [...new Set([
          ...(room.deliveredVideoPaths || []), room.delivery?.video?.path, video.path
        ].filter(Boolean))];
        room.delivery = {links: [], video, notes: text(body.notes, 'Delivery notes', 500), at: now()};
      } else {
        room.delivery = {links: deliveryLinks(body.links), notes: text(body.notes, 'Delivery notes'), at: now()};
      }
      room.timeline && (room.timeline.finalProofSharedAt = room.delivery.at);
      room.project = isAgreement ? 'AWAITING_REMAINING_PAYMENT' : 'AWAITING_CLIENT_APPROVAL';
      break;
    case 'handover':
      requireCondition(isAgreement && role === 'developer' &&
        room.project === 'AWAITING_HANDOVER' && room.escrow === 'REMAINING_HELD',
      'Handover is available after the remaining payment is verified.');
      {
        const scopeItems = room.proposal.scopeItems || [];
        const scope = body.scope;
        const files = body.files || [];
        requireCondition(scopeItems.length > 0 && Array.isArray(scope) && scope.length === scopeItems.length &&
          new Set(scope).size === scope.length &&
          scope.every(item => typeof item === 'string' && scopeItems.includes(item)),
        'Mark all agreement scope points as delivered.', 400);
        requireCondition(Array.isArray(files) && files.length > 0 && files.length <= 5,
          'Upload 1 to 5 handover files.', 400);
        const checkedFiles = files.map(file => handoverFile(file, room.proposal.agreementId, actorId));
        requireCondition(checkedFiles.reduce((sum, file) => sum + file.size, 0) <= 100 * 1024 * 1024,
          'The total size of handover files must not exceed 100 MB.', 400);
        const links = body.links ?? {};
        requireCondition(typeof links === 'object' && !Array.isArray(links),
          'Handover links are invalid.', 400);
        const checkedLinks = {
          website: handoverLink(links.website, 'Website link'),
          repository: handoverLink(links.repository, 'Repository link')
        };
        const handedOverAt = now();
        room.handover = {
          status: 'AWAITING_CLIENT',
          at: handedOverAt,
          deadlineAt: new Date(Date.parse(handedOverAt) + 7 * DAY_MS).toISOString(),
          notes: text(body.notes, 'Handover notes', 500),
          files: checkedFiles,
          links: checkedLinks,
          scope
        };
        room.timeline.handoverAt = handedOverAt;
        room.project = 'AWAITING_RESULT_ACCEPTANCE';
      }
      break;
    case 'accept-result':
      if (alreadyAutoAccepted) return;
      requireCondition(isAgreement && role === 'client' &&
        room.handover?.status === 'AWAITING_CLIENT', "Handover is not awaiting the Client's acceptance.");
      requireCondition(acceptResult(state, now()), 'The project result could not be accepted.');
      break;
    case 'revision':
      if (isAgreement) {
        requireCondition(room.project === 'AWAITING_REMAINING_PAYMENT' && room.escrow === 'DP_RELEASED' &&
          room.delivery && !room.delivery.approvedAt, "The final video is not awaiting the Client's review.");
        requireCondition(!state.payments.some(payment => payment.kind === 'REMAINING' && !terminal(payment.status)),
          'The remaining payment is still active. Wait for its status before requesting a revision.');
      } else {
        requireCondition(reviewing, 'Final delivery is already approved or is unavailable.');
      }
      if (Number.isInteger(room.proposal.revisionCount)) {
        requireCondition((room.revisionsUsed || 0) < room.proposal.revisionCount,
          'The number of free revisions in the proposal has been used.');
      }
      room.revision = {reason: text(body.reason, 'Revision reason', isAgreement ? 500 : 2000), at: now()};
      room.revisionsUsed = (room.revisionsUsed || 0) + 1;
      room.project = 'REVISION';
      break;
    case 'verify-payout':
      requireCondition(accepted && !room.demoPayoutVerified, 'Demo payout verification is not available.');
      room.demoPayoutVerified = true;
      break;
    case 'approve':
      requireCondition(!isAgreement, 'Use handover acceptance to complete this agreement.');
      requireCondition(reviewing, 'Final delivery is already approved or is unavailable.');
      requireCondition(room.escrow === 'FULL_PAYMENT_HELD', 'The DP and remaining payment must be verified.');
      requireCondition(room.demoPayoutVerified, 'The Developer must verify demo payout details.');
      room.delivery.approvedAt = now();
      startPayout(state, room.proposal.total, 'RELEASE_PENDING');
      break;
    case 'complete-payout':
      requireCondition(room.escrow === 'RELEASE_PENDING' && room.payout?.status === 'PROCESSING', 'The payout is not being processed.');
      room.payout.status = 'COMPLETED';
      room.escrow = 'RELEASED';
      room.project = 'COMPLETED';
      record(state, 'RELEASED', room.payout.net);
      break;
    case 'cancel':
      requireCondition(accepted && room.project === 'NOT_STARTED' &&
        state.payments.every(payment => ['EXPIRED', 'CANCELLED'].includes(payment.status)),
      'Cancellation is available only when there are no active transactions.');
      room.project = 'CANCELLED';
      break;
    case 'dispute':
      requireCondition(accepted && !room.dispute, 'A problem can be reported after the proposal is accepted, once per project.');
      if (isAgreement) {
        requireCondition(role === 'client' && room.escrow !== 'AWAITING_DP' &&
          !['COMPLETED', 'CANCELLED', 'DISPUTED', 'DISPUTE_RESOLVED'].includes(room.project),
        'The Client can report a problem after the DP is verified and before the project is completed.');
      }
      {
        const reportedAt = now();
        if (isAgreement) room.timeline.problemReportedAt = reportedAt;
        room.dispute = {
          status: 'NEEDS_REVIEW',
          openedBy: role,
          reason: text(body.reason, 'Problem report details'),
          at: reportedAt
        };
      }
      room.project = 'DISPUTED';
      break;
    case 'resolve-dispute':
      resolveDispute(state, body);
      break;
    default:
      requireCondition(false, 'Unknown action.', 400);
  }
}

function startPayout(state, amount, entry) {
  state.room.payout = {status: 'PROCESSING', gross: amount, fee: 0, net: amount};
  state.room.escrow = 'RELEASE_PENDING';
  record(state, entry, amount);
}

function resolveDispute(state, {outcome, partialRefund, decision}) {
  const {room, payments} = state;
  requireCondition(payments.every(payment => terminal(payment.status)), 'Resolve active transactions before reviewing this dispute.');
  requireCondition(['RELEASE_TO_DEVELOPER', 'PARTIAL_REFUND', 'FULL_REFUND'].includes(outcome), 'The review outcome is invalid.', 400);
  const paid = payments.filter(payment => payment.status === 'PAID').reduce((sum, payment) => sum + payment.amount, 0);
  if (stagedAgreement(room)) {
    const released = (room.releases || []).reduce((sum, item) => sum + item.amount, 0);
    const alreadyRefunded = (state.ledger || [])
      .filter(item => ['FULL_REFUND', 'PARTIAL_REFUND'].includes(item.entry))
      .reduce((sum, item) => sum + item.amount, 0);
    const held = Math.max(0, paid - released - alreadyRefunded);
    const refund = outcome === 'FULL_REFUND' ? held : outcome === 'PARTIAL_REFUND' ? partialRefund : 0;
    requireCondition(Number.isInteger(refund) && refund >= 0 && refund <= held &&
      (outcome !== 'PARTIAL_REFUND' || (refund > 0 && refund < held)),
    'The simulated refund amount is invalid.', 400);
    requireCondition(outcome !== 'RELEASE_TO_DEVELOPER' || held > 0,
      'There are no payments available to release.', 409);
    const net = held - refund;
    room.dispute = {...room.dispute, status: 'RESOLVED', outcome, refund, net,
      decision: text(decision, 'Decision rationale'), resolvedAt: now()};
    room.timeline.problemResolvedAt = room.dispute.resolvedAt;
    if (refund) record(state, outcome, refund);
    if (net) {
      room.releases ||= [];
      room.releases.push({kind: 'DISPUTE', amount: net, at: room.dispute.resolvedAt});
      record(state, 'DISPUTE_RELEASED', net);
      room.escrow = 'RELEASED';
      room.project = 'DISPUTE_RESOLVED';
    } else {
      room.escrow = refund ? 'REFUNDED' : (released ? 'DP_RELEASED' : 'AWAITING_DP');
      room.project = 'CANCELLED';
    }
    return;
  }
  const refund = outcome === 'FULL_REFUND' ? paid : outcome === 'PARTIAL_REFUND' ? partialRefund : 0;
  requireCondition(Number.isInteger(refund) && refund >= 0 && refund <= paid &&
    (outcome !== 'PARTIAL_REFUND' || (refund > 0 && refund < paid)), 'The simulated refund amount is invalid.', 400);
  requireCondition(outcome !== 'RELEASE_TO_DEVELOPER' || paid > 0, 'There are no payments available to release.');
  const net = paid - refund;
  requireCondition(!net || room.demoPayoutVerified, 'Demo payout details have not been verified.');
  room.dispute = {...room.dispute, status: 'RESOLVED', outcome, refund, net,
    decision: text(decision, 'Decision rationale'), resolvedAt: now()};
  if (refund) record(state, outcome, refund);
  if (net) {
    startPayout(state, net, 'DISPUTE_RELEASE_PENDING');
    room.project = 'DISPUTE_RESOLVED';
  } else {
    delete room.payout;
    room.escrow = refund ? 'REFUNDED' : 'AWAITING_DP';
    room.project = 'CANCELLED';
  }
}

export function checkoutOrder(state, role, kind, makeId = () => `devmatch-${crypto.randomUUID()}`) {
  requireCondition(role === 'client', 'Only the Client can make project payments.', 403);
  requireCondition(['DP', 'REMAINING'].includes(kind), 'The payment type is not valid.', 400);
  const {room, payments} = state;
  requireCondition(room?.proposal.status === 'ACCEPTED' && !room.dispute &&
    !['CANCELLED', 'COMPLETED'].includes(room.project),     'The proposal is not ready for payment.');
  const existing = payments.find(payment => payment.kind === kind && !terminal(payment.status));
  requireCondition(existing?.status !== 'PAID', 'This payment has already been verified.');
  const canPayRemaining = stagedAgreement(room)
    ? room.escrow === 'DP_RELEASED' && room.progressReview?.approvedAt && room.delivery?.at &&
      room.project === 'AWAITING_REMAINING_PAYMENT'
    : room.escrow === 'DP_HELD';
  requireCondition(kind === 'DP' || canPayRemaining, 'The DP and final video must be approved before final payment.');
  if (existing) return {order: existing};
  requireCondition(payments.length < 100, 'The payment attempt limit for this project has been reached.');
  const order = {order_id: makeId(), kind, amount: kind === 'DP' ? room.proposal.dp : room.proposal.remaining, status: 'PENDING'};
  payments.push(order);
  return {order, newOrderId: order.order_id};
}

function gatewayState({transaction_status, fraud_status}) {
  switch (transaction_status) {
    case 'settlement': return !fraud_status || fraud_status === 'accept' ? 'PAID' : 'PROCESSING';
    case 'capture': return fraud_status === 'accept' ? 'PAID' : 'PROCESSING';
    case 'authorize':
    case 'pending': return 'PROCESSING';
    case 'expire': return 'EXPIRED';
    case 'cancel': return 'CANCELLED';
    case 'deny':
    case 'failure': return 'FAILED';
    default: return null;
  }
}

export function reconcile(state, orderId, verified, event, time = Date.now()) {
  const order = state.payments.find(payment => payment.order_id === orderId);
  requireCondition(order, 'Order ID was not found.', 404);
  if (!verified) {
    requireCondition(!event, 'The transaction status is not available in Midtrans.', 502);
    // Orders created before the 10-minute limit still use their original 24-hour session.
    const expiresAt = order.snapExpiresAt ?? (order.snapCreatedAt ? order.snapCreatedAt + 24 * 3_600_000 : Infinity);
    if (order.status === 'PENDING' && expiresAt <= time) {
      order.status = 'EXPIRED';
    }
    return;
  }
  requireCondition(verified.order_id === orderId && matchingAmount(verified.gross_amount, order.amount) &&
    (!verified.currency || verified.currency === 'IDR'), 'The Midtrans transaction details do not match.', 422);
  if (event) {
    requireCondition(matchingAmount(event.gross_amount, order.amount), 'The webhook payment amount does not match.', 422);
    const key = JSON.stringify([orderId, verified.transaction_id, verified.transaction_status, verified.status_code, verified.fraud_status]);
    if (!state.events.some(item => item.key === key)) state.events.push({key, at: now()});
  }
  const status = gatewayState(verified);
  if (!status || terminal(order.status) || time < (order.checkedAt ?? 0)) return;
  order.checkedAt = time;
  order.status = status;
  if (status !== 'PAID') return;
  order.paid_at = now();
  const dp = order.kind === 'DP';
  if (stagedAgreement(state.room)) {
    ensureAgreementTimeline(state.room);
    if (dp) {
      state.room.escrow = 'DP_HELD';
      state.room.project = 'IN_PROGRESS';
      state.room.timeline.dpPaidAt ||= order.paid_at;
    } else {
      state.room.escrow = 'REMAINING_HELD';
      state.room.project = 'AWAITING_HANDOVER';
      state.room.timeline.remainingPaidAt ||= order.paid_at;
    }
  } else {
    state.room.escrow = dp ? 'DP_HELD' : 'FULL_PAYMENT_HELD';
    if (dp && state.room.project === 'NOT_STARTED') state.room.project = 'IN_PROGRESS';
  }
  record(state, state.room.escrow, order.amount, orderId);
}
