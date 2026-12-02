const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {runInNewContext}=require('node:vm');

test('The deployment config accepts both Midtrans Sandbox Client Key formats',()=>{
  const source=fs.readFileSync('scripts/build-deployment-config.cjs','utf8');
  const build=(environment,clientKey)=>{
    let output;
    runInNewContext(source,{
      __dirname:'scripts',
      process:{env:{
        DEVMATCH_MIDTRANS_ENVIRONMENT:environment,
        DEVMATCH_MIDTRANS_CLIENT_KEY:clientKey,
        DEVMATCH_SUPABASE_URL:'https://fixture.supabase.co',
        DEVMATCH_SUPABASE_ANON_KEY:'public-test-key'
      }},
      URL,
      require:module=>module==='node:fs'?{writeFileSync(_path,value){output=value;}}:require(module)
    });
    const window={};
    runInNewContext(output,{window});
    return window.DEVMATCH_PUBLIC_CONFIG;
  };
  for(const clientKey of ['SB-Mid-client-fixture','Mid-client-fixture']){
    const config=build('sandbox',clientKey);
    assert.equal(config.midtransPaymentsEnabled,true);
    assert.equal(config.midtransClientKey,clientKey);
    assert.equal(config.midtransSnapJsUrl,'https://app.sandbox.midtrans.com/snap/snap.js');
  }
  assert.throws(()=>build('sandbox','SB-Mid-server-fixture'),/supported format/);
  assert.throws(()=>build('production','SB-Mid-client-fixture'),/supported format/);
});

test('Agreement created is complete even when the legacy agreement has no timestamp',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  const step=payment.slice(
    payment.indexOf("timelineStep(1, 'Agreement created'"),
    payment.indexOf("timelineStep(2, 'DP paid'")
  );
  assert.match(payment,/completed = Boolean\(at\)\) => \{\s*const done = Boolean\(completed\)/);
  assert.match(step,/true\),\s*$/);
  assert.match(payment,/done && at \? `<time/);
});

test('Progress review remains upcoming until the down payment is recorded as paid',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  assert.match(payment,/const dpPaid = payments\.some\(payment => payment\.kind === 'DP' && payment\.status === 'PAID'\)/);
  assert.match(payment,/const progressStatus = progressDone \|\| !dpPaid \? 'Upcoming'[\s\S]*?'Waiting for developer'/);
  assert.match(payment,/Number\(proposal\.dp\) \|\| 0, dpAction, dpPaid\)/);
  assert.match(payment,/const awaitingProgress = developer && dpPaid && room\.project === 'IN_PROGRESS' &&\s*room\.escrow === 'DP_HELD'/);
  assert.match(payment,/Coming soon\. Upload progress will be available here\./);
  assert.doesNotMatch(payment,/section\('Upload progress', form\('progress'/);
});

test('DP paid notifications open the participant conversation',()=>{
  const migration=fs.readFileSync('supabase/migrations/20261126110000_payments.sql','utf8');
  const notifications=fs.readFileSync('assets/js/notifications.js','utf8');
  assert.match(migration,/insert into public\.notifications[\s\S]*?select a\.client_id[\s\S]*?a\.client_id, 'client', 'payment', c\.project_id, a\.conversation_id/);
  assert.match(migration,/insert into public\.notifications[\s\S]*?select a\.developer_id[\s\S]*?a\.client_id, 'client', 'payment', c\.project_id, a\.conversation_id/);
  assert.match(notifications,/if \(notification\.conversation_id\) \{\s*const role = workspace === 'client' \? '&role=client' : '';\s*return `devmatch-chat\.html\?conversation=\$\{encodeURIComponent\(notification\.conversation_id\)\}\$\{role\}`/);
  assert.match(notifications,/detail\.filter === 'payments' \? 'Open project'/);
});

test('Paid proposal cards keep role-specific upload and payment timeline actions',()=>{
  const chat=fs.readFileSync('assets/js/chat.js','utf8');
  assert.match(chat,/project === 'IN_PROGRESS' && escrow === 'DP_HELD'/);
  assert.match(chat,/button\('Upload progress', ` data-proposal-progress="\$\{cardId\}"/);
  assert.match(chat,/button\('Project payments', ` data-proposal-payments="\$\{cardId\}"/);
  assert.match(chat,/window\.DEVMATCH_ROOM_PAYMENT\?\.openAgreement\(\{/);
});

test('Agreement timeline header has no Open chat action and retains its close button',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  const header=payment.slice(
    payment.indexOf('<div class="agreement-header-actions">'),
    payment.indexOf('<div class="agreement-workspace">')
  );
  assert.doesNotMatch(header,/Open chat|data-action="back-to-chat"/);
  assert.match(header,/class="agreement-close-button" data-action="close-dialog"/);
});

test('Agreement payment dialog closes on backdrop clicks, not clicks inside it',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  assert.match(payment,/dialog\.addEventListener\('click', event => \{\s*if \(event\.target !== dialog\) return;\s*const rect = dialog\.getBoundingClientRect\(\);[\s\S]*?if \(outside\) dialog\.close\(\);/);
});

test('Agreement state changes broadcast privately and refresh the open timeline',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  const migration=fs.readFileSync('supabase/migrations/202611260003_payment_agreement_realtime.sql','utf8');
  assert.match(payment,/client\.channel\(`payment-agreement:\$\{agreementId\}`, \{config: \{private: true\}\}\)/);
  assert.match(payment,/\.on\('broadcast', \{event: 'refresh'\}, \(\) => refreshAgreementRoom\(key\)\)/);
  assert.match(payment,/flushAgreementRefresh\(key\)/);
  assert.match(payment,/periodic refresh remains active/);
  assert.match(migration,/can_receive_payment_agreement_updates/);
  assert.match(migration,/create policy "Participants can receive agreement payment updates"/);
  assert.match(migration,/realtime\.send\([\s\S]*?'payment-agreement:'/);
  assert.match(migration,/create trigger payment_agreement_rooms_broadcast_updates[\s\S]*?after insert or update/);
});

test('Client DP checkout embeds Snap in the existing payment dialog',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  const html=fs.readFileSync('devmatch-chat.html','utf8');
  assert.match(html,/<dialog id="roomPaymentCheckoutDialog"/);
  assert.match(html,/id="roomPaymentSnapEmbed"/);
  assert.match(html,/data-checkout-continue>Pay now/);
  assert.match(payment,/if \(\['DP', 'REMAINING'\]\.includes\(action\) && !fields\.confirmed && isAgreementContext\(\)\)\s*\{\s*showCheckoutConfirmation\(action\)/);
  assert.match(payment,/snap\.embed\(checkout\.token, \{embedId: snapEmbed\.id,[\s\S]*?onSuccess: refresh, onPending: refresh, onError: refresh, onClose: refresh/);
  assert.match(payment,/script\.dataset\.clientKey = clientKey/);
  assert.match(payment,/startCheckoutPolling\(\{key, agreementId, orderId: checkout\.orderId, kind: action\}, \{active: true\}\)/);
  assert.match(payment,/window\.setInterval\(\(\) => \{\s*if \(document\.visibilityState !== 'visible'\) return;\s*checkoutPolls\.forEach\(paymentState => void refreshCheckoutPayment\(paymentState\)\)/);
  assert.match(payment,/window\.addEventListener\('focus',[\s\S]*?checkoutPolls\.forEach\(payment => void refreshCheckoutPayment\(payment\)/);
  assert.match(payment,/checkout expires in 10 minutes and you can retry/i);
  assert.match(payment,/window\.dispatchEvent\(new CustomEvent\('devmatch:agreement-payment-status'/);
  assert.match(payment,/refreshAgreementRoom\(key\)/);
  assert.match(payment,/checkoutConfigured/);
  assert.doesNotMatch(payment,/request\(key, 'demo-payment'/);
  assert.match(payment,/Demo only\. No real money is charged/);
  assert.match(payment,/snap\.embed\(checkout\.token, \{embedId: snapEmbed\.id/);
  assert.doesNotMatch(payment,/48 hours/);
  assert.match(html,/id="roomPaymentDemoGuide"[\s\S]*?https:\/\/simulator\.sandbox\.midtrans\.com\/bca\/va\/index/);
  assert.match(html,/id="roomPaymentCheckoutNote"/);
  assert.match(html,/id="roomPaymentSnapStatus" role="status" aria-live="polite"/);
  assert.doesNotMatch(payment,/startDpStatusPolling|paymentOrderId|paymentId/);
  assert.match(payment,/function openAgreement\(agreement, \{action = null, operation = 'snapshot'\} = \{\}\)/);
  assert.doesNotMatch(html,/roomPaymentSnapDialog|id="roomPaymentSnap"/);
  assert.match(html,/<dialog id="roomPaymentDialog"[^>]*lang="en"/);
  assert.doesNotMatch(payment,/window\.open\(|window\.location\.(assign|replace)|redirectUrl|checkoutUrl/);
});

test('Proposal card refreshes from verified payment updates and participant-scoped Realtime',()=>{
  const chat=fs.readFileSync('assets/js/chat.js','utf8');
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  const api=fs.readFileSync('supabase/functions/chat-api/index.ts','utf8');
  assert.match(chat,/window\.addEventListener\('devmatch:agreement-payment-status', \(\{detail\}\) => \{/);
  assert.match(chat,/Object\.assign\(agreement, updates\);\s*redrawProposalCard\(proposal\)/);
  assert.match(payment,/window\.dispatchEvent\(new CustomEvent\('devmatch:agreement-payment-status'/);
  assert.match(payment,/watchAgreementRealtime/);
  assert.match(api,/payment_agreement_rooms[\s\S]*?get_agreement_proposal_rating_states/);
  assert.doesNotMatch(chat,/table: 'payments'/);
  assert.match(chat,/async function loadMessages\(conversationId\)[\s\S]*?renderMessagesThread\(\)/);
});

test('Completed proposal cards keep rating private until publication and show released funds',()=>{
  const chat=fs.readFileSync('assets/js/chat.js','utf8');
  const ratingMigration=fs.readFileSync('supabase/migrations/202612020002_legacy_room_rating_windows.sql','utf8');
  assert.match(chat,/ratingState === 'other_submitted'[\s\S]*?has submitted a review/);
  assert.match(chat,/ratingState === 'submitted'[\s\S]*?Your rating:/);
  assert.match(chat,/ratingState === 'published'[\s\S]*?rating\.ratings\?\.client[\s\S]*?rating\.ratings\?\.developer/);
  assert.match(chat,/Funds released: \$\{formatProposalAmount\(remaining\)\} has been released to you/);
  assert.match(ratingMigration,/'other_submitted'[\s\S]*?'published'[\s\S]*?counterpartRating/);
  assert.match(ratingMigration,/case when v_other_review\.status = 'published' then v_other_review\.comment else null end/);
});

test('Progress limit errors are English and rendered in the progress dialog',()=>{
  const state=fs.readFileSync('supabase/functions/payment-api/state.mjs','utf8');
  const chat=fs.readFileSync('assets/js/chat.js','utf8');
  const html=fs.readFileSync('devmatch-chat.html','utf8');
  assert.match(state,/You have reached the maximum number of progress updates for this project\./);
  assert.match(chat,/setProgressStatus\(error\.message \|\| 'Progress could not be submitted\. Please try again\.'/);
  assert.match(html,/<p id="proposalProgressStatus"[^>]*role="status"[^>]*hidden><\/p>/);
});

test('Payment checkout has no redirect, new-tab flow, or legacy return URL handling',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  assert.doesNotMatch(payment,/window\.open\(|checkoutTab|window\.location\.(assign|replace)|redirectUrl|paymentAgreement|paymentProject/);
});

test('Agreement actions reuse the proposal details popup and print its proposal terms',()=>{
  const payment=fs.readFileSync('assets/js/chat-payment.js','utf8');
  const chat=fs.readFileSync('assets/js/chat.js','utf8');
  const html=fs.readFileSync('devmatch-chat.html','utf8');
  const css=fs.readFileSync('assets/css/chat-payment.css','utf8');
  assert.match(html,/id="projectProposalDetailsDialog"/);
  assert.match(html,/id="proposalDetailsPrintContent"/);
  assert.doesNotMatch(html,/roomAgreementDetailsDialog/);
  assert.match(payment,/data-action="view-proposal-details"/);
  assert.match(payment,/window\.DEVMATCH_PROPOSAL_DETAILS\?\.open\(agreementProposalId\)/);
  assert.match(payment,/window\.DEVMATCH_PROPOSAL_DETAILS\?\.preparePrint\(agreementProposalId\)/);
  assert.match(payment,/agreementProposalId = agreement\.proposalId \|\| null/);
  assert.match(chat,/window\.DEVMATCH_PROPOSAL_DETAILS = \{[\s\S]*?open\(proposalId\)[\s\S]*?openProposalDetails\(proposal\)[\s\S]*?preparePrint\(proposalId\)/);
  assert.match(chat,/openProposalDetails\(proposal, \{showDialog: false\}\)/);
  assert.match(chat,/header\.querySelector\('\[data-close-proposal-details\]'\)\?\.remove\(\)/);
  assert.match(payment,/if \(action === 'print-agreement'\) \{[\s\S]*?window\.print\(\)/);
  assert.match(css,/body > \* \{\s*display: none !important;\s*\}[\s\S]*?body > #proposalDetailsPrintContent \{\s*display: block !important;/);
});
