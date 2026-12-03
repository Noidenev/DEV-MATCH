begin;

create or replace function public.get_agreement_proposal_rating_state(
  p_agreement_id uuid,
  p_viewer_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_agreement public.project_agreements%rowtype;
  v_window public.agreement_review_windows%rowtype;
  v_state jsonb;
  v_role text;
  v_reviewee_id uuid;
  v_own_review public.agreement_reviews%rowtype;
  v_other_review public.agreement_reviews%rowtype;
  v_own_rating numeric;
  v_other_rating numeric;
  v_client_rating numeric;
  v_developer_rating numeric;
  v_eligible boolean;
  v_window_open boolean;
  v_rating_state text;
  v_reason text;
begin
  if p_viewer_id is null or (
    auth.uid() is distinct from p_viewer_id
    and current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
  ) then
    raise exception 'Agreement participant access is required' using errcode = '42501';
  end if;

  select * into v_agreement from public.project_agreements where id = p_agreement_id;
  if not found or p_viewer_id not in (v_agreement.client_id, v_agreement.developer_id) then
    raise exception 'Agreement participant access is required' using errcode = '42501';
  end if;
  v_role := case when p_viewer_id = v_agreement.client_id then 'client' else 'developer' end;
  v_reviewee_id := case when v_role = 'client' then v_agreement.developer_id else v_agreement.client_id end;

  select state into v_state from public.payment_agreement_rooms
    where agreement_id = p_agreement_id;
  v_eligible := coalesce(public.agreement_review_window_eligible(p_agreement_id, v_state), false);
  select * into v_window from public.agreement_review_windows where agreement_id = p_agreement_id;
  select * into v_own_review from public.agreement_reviews
    where reviewer_id = p_viewer_id
      and (agreement_id = p_agreement_id or (
        source = 'legacy' and exists (
          select 1 from public.project_engagements engagement
          where engagement.id = agreement_reviews.engagement_id
            and engagement.conversation_id = v_agreement.conversation_id
        )
      ))
    order by (agreement_id = p_agreement_id) desc
    limit 1;
  select * into v_other_review from public.agreement_reviews
    where reviewer_id = v_reviewee_id
      and (agreement_id = p_agreement_id or (
        source = 'legacy' and exists (
          select 1 from public.project_engagements engagement
          where engagement.id = agreement_reviews.engagement_id
            and engagement.conversation_id = v_agreement.conversation_id
        )
      ))
    order by (agreement_id = p_agreement_id) desc
    limit 1;

  v_own_rating := case
    when v_own_review.id is null then null
    when v_own_review.overall_rating is not null then v_own_review.overall_rating
    when v_own_review.source = 'legacy' then v_own_review.legacy_rating
    when v_own_review.reviewer_role = 'client'
      then (v_own_review.quality_of_work + v_own_review.communication
        + v_own_review.meeting_deadline)::numeric / 3
    else (v_own_review.clarity_of_brief + v_own_review.responsiveness
      + v_own_review.respecting_scope)::numeric / 3
  end;
  v_other_rating := case
    when v_other_review.id is null then null
    when v_other_review.overall_rating is not null then v_other_review.overall_rating
    when v_other_review.source = 'legacy' then v_other_review.legacy_rating
    when v_other_review.reviewer_role = 'client'
      then (v_other_review.quality_of_work + v_other_review.communication
        + v_other_review.meeting_deadline)::numeric / 3
    else (v_other_review.clarity_of_brief + v_other_review.responsiveness
      + v_other_review.respecting_scope)::numeric / 3
  end;
  v_window_open := v_eligible and v_window.agreement_id is not null
    and now() >= v_window.opens_at and now() < v_window.closes_at;

  if v_own_review.id is not null then
    v_rating_state := case
      when v_own_review.status = 'published'
        and v_other_review.status = 'published' then 'published'
      else 'submitted'
    end;
  elsif v_window_open and v_other_review.id is not null then
    v_rating_state := 'other_submitted';
  elsif v_window_open then
    v_rating_state := 'can_rate';
  else
    v_rating_state := 'unavailable';
  end if;

  v_reason := case
    when not v_eligible then 'Rating is available after the project is completed.'
    when v_window.agreement_id is null then 'The rating window is being prepared. Refresh shortly.'
    when now() < v_window.opens_at then 'The rating window has not opened yet.'
    when now() >= v_window.closes_at then 'The 14-day rating window has ended.'
    else null
  end;
  if v_rating_state = 'published' then
    v_client_rating := case when v_role = 'client' then v_own_rating else v_other_rating end;
    v_developer_rating := case when v_role = 'developer' then v_own_rating else v_other_rating end;
  end if;

  return jsonb_build_object(
    'state', v_rating_state,
    'reason', case when v_rating_state = 'unavailable' then v_reason else null end,
    'canReview', v_rating_state in ('can_rate', 'other_submitted'),
    'hasSubmitted', v_own_review.id is not null,
    'counterpartSubmitted', v_other_review.id is not null,
    'published', coalesce(v_own_review.status = 'published', false),
    'counterpartPublished', coalesce(v_other_review.status = 'published', false),
    'windowClosed', v_window.agreement_id is not null and now() >= v_window.closes_at,
    'ownRating', v_own_rating,
    'counterpartRating', v_other_rating,
    'counterpartReviewerName', v_other_review.reviewer_name,
    'opensAt', v_window.opens_at,
    'closesAt', v_window.closes_at,
    'submittedAt', v_own_review.submitted_at,
    'mine', case when v_own_review.id is not null then jsonb_build_object(
      'rating', v_own_rating,
      'feedback', v_own_review.comment,
      'published', v_own_review.status = 'published',
      'submittedAt', v_own_review.submitted_at
    ) else null end,
    'other', case when v_other_review.id is not null then jsonb_build_object(
      'name', v_other_review.reviewer_name,
      'submitted', true,
      'published', v_other_review.status = 'published',
      'rating', v_other_rating,
      'feedback', v_other_review.comment,
      'submittedAt', v_other_review.submitted_at
    ) else null end,
    'ratings', case when v_rating_state = 'published' then jsonb_build_object(
      'client', v_client_rating,
      'developer', v_developer_rating
    ) else null end
  );
end;
$$;

commit;
