begin;

alter table public.agreement_reviews
  add column overall_rating smallint;

do $$
declare
  v_constraint text;
begin
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.agreement_reviews'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%legacy_rating%'
  loop
    execute format('alter table public.agreement_reviews drop constraint %I', v_constraint);
  end loop;
end;
$$;

alter table public.agreement_reviews
  add constraint agreement_reviews_rating_shape_check check (
    (
      source = 'legacy'
      and overall_rating is null
      and (engagement_id is not null or agreement_id is not null)
      and quality_of_work is null
      and communication is null
      and meeting_deadline is null
      and clarity_of_brief is null
      and responsiveness is null
      and respecting_scope is null
      and legacy_rating between 1 and 5
      and char_length(comment) <= 2000
    )
    or (
      source = 'agreement'
      and agreement_id is not null
      and engagement_id is null
      and legacy_rating is null
      and char_length(comment) <= 500
      and (
        (
          overall_rating is not null
          and overall_rating between 1 and 5
          and quality_of_work is null
          and communication is null
          and meeting_deadline is null
          and clarity_of_brief is null
          and responsiveness is null
          and respecting_scope is null
        )
        or (
          overall_rating is null
          and (
            (
              reviewer_role = 'client'
              and quality_of_work between 1 and 5
              and communication between 1 and 5
              and meeting_deadline between 1 and 5
              and clarity_of_brief is null
              and responsiveness is null
              and respecting_scope is null
            )
            or (
              reviewer_role = 'developer'
              and clarity_of_brief between 1 and 5
              and responsiveness between 1 and 5
              and respecting_scope between 1 and 5
              and quality_of_work is null
              and communication is null
              and meeting_deadline is null
            )
          )
        )
      )
    )
  );

create or replace function public.update_agreement_rating_aggregate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old_weight integer := 0;
  v_new_weight integer := 0;
  v_user_id uuid;
  v_profile_role text;
  v_overall_units integer;
begin
  if tg_op <> 'INSERT' and old.status = 'published' then v_old_weight := 1; end if;
  if tg_op <> 'DELETE' and new.status = 'published' then v_new_weight := 1; end if;

  if tg_op <> 'INSERT' and v_old_weight = 1 then
    v_user_id := old.reviewee_id;
    v_profile_role := old.reviewee_role;
    v_overall_units := case
      when old.source = 'legacy' then old.legacy_rating * 3
      when old.overall_rating is not null then old.overall_rating * 3
      when old.reviewer_role = 'client' then old.quality_of_work + old.communication + old.meeting_deadline
      else old.clarity_of_brief + old.responsiveness + old.respecting_scope
    end;
    insert into public.agreement_rating_aggregates (
      user_id, profile_role, review_count, overall_score_units,
      quality_of_work_sum, communication_sum, meeting_deadline_sum,
      clarity_of_brief_sum, responsiveness_sum, respecting_scope_sum,
      criteria_review_count
    ) values (
      v_user_id, v_profile_role, -1, -v_overall_units,
      -coalesce(old.quality_of_work, 0), -coalesce(old.communication, 0),
      -coalesce(old.meeting_deadline, 0), -coalesce(old.clarity_of_brief, 0),
      -coalesce(old.responsiveness, 0), -coalesce(old.respecting_scope, 0),
      case when old.source = 'agreement'
        and (old.quality_of_work is not null or old.clarity_of_brief is not null)
        then -1 else 0 end
    )
    on conflict (user_id, profile_role) do update set
      review_count = agreement_rating_aggregates.review_count + excluded.review_count,
      overall_score_units = agreement_rating_aggregates.overall_score_units + excluded.overall_score_units,
      quality_of_work_sum = agreement_rating_aggregates.quality_of_work_sum + excluded.quality_of_work_sum,
      communication_sum = agreement_rating_aggregates.communication_sum + excluded.communication_sum,
      meeting_deadline_sum = agreement_rating_aggregates.meeting_deadline_sum + excluded.meeting_deadline_sum,
      clarity_of_brief_sum = agreement_rating_aggregates.clarity_of_brief_sum + excluded.clarity_of_brief_sum,
      responsiveness_sum = agreement_rating_aggregates.responsiveness_sum + excluded.responsiveness_sum,
      respecting_scope_sum = agreement_rating_aggregates.respecting_scope_sum + excluded.respecting_scope_sum,
      criteria_review_count = agreement_rating_aggregates.criteria_review_count + excluded.criteria_review_count,
      updated_at = now();
  end if;

  if tg_op <> 'DELETE' and v_new_weight = 1 then
    v_overall_units := case
      when new.source = 'legacy' then new.legacy_rating * 3
      when new.overall_rating is not null then new.overall_rating * 3
      when new.reviewer_role = 'client' then new.quality_of_work + new.communication + new.meeting_deadline
      else new.clarity_of_brief + new.responsiveness + new.respecting_scope
    end;
    insert into public.agreement_rating_aggregates (
      user_id, profile_role, review_count, overall_score_units,
      quality_of_work_sum, communication_sum, meeting_deadline_sum,
      clarity_of_brief_sum, responsiveness_sum, respecting_scope_sum,
      criteria_review_count
    ) values (
      new.reviewee_id, new.reviewee_role, 1, v_overall_units,
      coalesce(new.quality_of_work, 0), coalesce(new.communication, 0),
      coalesce(new.meeting_deadline, 0), coalesce(new.clarity_of_brief, 0),
      coalesce(new.responsiveness, 0), coalesce(new.respecting_scope, 0),
      case when new.source = 'agreement'
        and (new.quality_of_work is not null or new.clarity_of_brief is not null)
        then 1 else 0 end
    )
    on conflict (user_id, profile_role) do update set
      review_count = agreement_rating_aggregates.review_count + excluded.review_count,
      overall_score_units = agreement_rating_aggregates.overall_score_units + excluded.overall_score_units,
      quality_of_work_sum = agreement_rating_aggregates.quality_of_work_sum + excluded.quality_of_work_sum,
      communication_sum = agreement_rating_aggregates.communication_sum + excluded.communication_sum,
      meeting_deadline_sum = agreement_rating_aggregates.meeting_deadline_sum + excluded.meeting_deadline_sum,
      clarity_of_brief_sum = agreement_rating_aggregates.clarity_of_brief_sum + excluded.clarity_of_brief_sum,
      responsiveness_sum = agreement_rating_aggregates.responsiveness_sum + excluded.responsiveness_sum,
      respecting_scope_sum = agreement_rating_aggregates.respecting_scope_sum + excluded.respecting_scope_sum,
      criteria_review_count = agreement_rating_aggregates.criteria_review_count + excluded.criteria_review_count,
      updated_at = now();
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function public.get_my_agreement_review_state(p_agreement_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_agreement public.project_agreements%rowtype;
  v_window public.agreement_review_windows%rowtype;
  v_role text;
  v_reviewee_id uuid;
  v_own_review public.agreement_reviews%rowtype;
  v_counterpart_review public.agreement_reviews%rowtype;
  v_own_rating numeric;
  v_counterpart_rating numeric;
begin
  select * into v_agreement from public.project_agreements where id = p_agreement_id;
  if not found or auth.uid() not in (v_agreement.client_id, v_agreement.developer_id) then
    raise exception 'Agreement participant access is required' using errcode = '42501';
  end if;
  v_role := case when auth.uid() = v_agreement.client_id then 'client' else 'developer' end;
  v_reviewee_id := case when v_role = 'client' then v_agreement.developer_id else v_agreement.client_id end;
  select * into v_window from public.agreement_review_windows where agreement_id = p_agreement_id;
  select * into v_own_review from public.agreement_reviews
    where reviewer_id = auth.uid()
      and (agreement_id = p_agreement_id or (
        source = 'legacy' and exists (
          select 1 from public.project_engagements e
          where e.id = agreement_reviews.engagement_id
            and e.conversation_id = v_agreement.conversation_id
        )
      ))
    order by (agreement_id = p_agreement_id) desc
    limit 1;
  select * into v_counterpart_review from public.agreement_reviews
    where reviewer_id = v_reviewee_id
      and (agreement_id = p_agreement_id or (
        source = 'legacy' and exists (
          select 1 from public.project_engagements e
          where e.id = agreement_reviews.engagement_id
            and e.conversation_id = v_agreement.conversation_id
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
  v_counterpart_rating := case
    when v_counterpart_review.status <> 'published' then null
    when v_counterpart_review.overall_rating is not null then v_counterpart_review.overall_rating
    when v_counterpart_review.source = 'legacy' then v_counterpart_review.legacy_rating
    when v_counterpart_review.reviewer_role = 'client'
      then (v_counterpart_review.quality_of_work + v_counterpart_review.communication
        + v_counterpart_review.meeting_deadline)::numeric / 3
    else (v_counterpart_review.clarity_of_brief + v_counterpart_review.responsiveness
      + v_counterpart_review.respecting_scope)::numeric / 3
  end;

  return jsonb_build_object(
    'canReview', v_window.agreement_id is not null and now() >= v_window.opens_at
      and now() < v_window.closes_at and v_own_review.id is null,
    'hasSubmitted', v_own_review.id is not null,
    'counterpartSubmitted', v_counterpart_review.id is not null,
    'published', coalesce(v_own_review.status = 'published', false),
    'counterpartPublished', coalesce(v_counterpart_review.status = 'published', false),
    'windowClosed', v_window.agreement_id is not null and now() >= v_window.closes_at,
    'ownRating', v_own_rating,
    'counterpartRating', v_counterpart_rating,
    'counterpartReviewerName', v_counterpart_review.reviewer_name,
    'opensAt', v_window.opens_at,
    'closesAt', v_window.closes_at,
    'submittedAt', v_own_review.submitted_at
  );
end;
$$;

create or replace function public.submit_agreement_review(
  p_agreement_id uuid,
  p_criteria jsonb,
  p_comment text default ''
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agreement public.project_agreements%rowtype;
  v_state jsonb;
  v_window public.agreement_review_windows%rowtype;
  v_role text;
  v_reviewee_id uuid;
  v_reviewer_name text;
  v_reviewer_initials text;
  v_title text;
  v_badge text;
  v_deadline date;
  v_delivered_at date;
  v_review_id uuid;
  v_counterpart_id uuid;
  v_counterpart_submitted boolean := false;
  v_overall_rating smallint;
begin
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '42501'; end if;
  select * into v_agreement from public.project_agreements where id = p_agreement_id for update;
  if not found or auth.uid() not in (v_agreement.client_id, v_agreement.developer_id) then
    raise exception 'Agreement participant access is required' using errcode = '42501';
  end if;
  v_role := case when auth.uid() = v_agreement.client_id then 'client' else 'developer' end;
  v_reviewee_id := case when v_role = 'client' then v_agreement.developer_id else v_agreement.client_id end;
  select state into v_state from public.payment_agreement_rooms
    where agreement_id = p_agreement_id for update;
  if not public.agreement_review_window_eligible(p_agreement_id, v_state) then
    raise exception 'Only completed, paid agreements can be reviewed' using errcode = '23514';
  end if;
  select * into v_window from public.agreement_review_windows where agreement_id = p_agreement_id for update;
  if not found then raise exception 'The review window is not available' using errcode = '23514'; end if;
  if now() < v_window.opens_at or now() >= v_window.closes_at then
    raise exception 'The 14-day review window has closed or is not open yet' using errcode = '23514';
  end if;
  if exists (
    select 1
    from public.agreement_reviews legacy
    join public.project_engagements e on e.id = legacy.engagement_id
    where legacy.source = 'legacy'
      and legacy.reviewer_id = auth.uid()
      and legacy.reviewee_id = v_reviewee_id
      and e.conversation_id = v_agreement.conversation_id
  ) then
    raise exception 'A legacy review already exists for this project and direction'
      using errcode = '23514';
  end if;
  select exists (
    select 1 from public.agreement_reviews
    where agreement_id = p_agreement_id and reviewer_id = v_reviewee_id
  ) into v_counterpart_submitted;
  if coalesce(jsonb_typeof(p_criteria), '') <> 'object'
    or char_length(coalesce(p_comment, '')) > 500 then
    raise exception 'Invalid criteria or comment length' using errcode = '23514';
  end if;
  if p_criteria ? 'rating' then
    if (select count(*) from jsonb_object_keys(p_criteria)) <> 1
      or coalesce(p_criteria->>'rating' !~ '^[1-5]$', true) then
      raise exception 'The overall rating must be an integer from 1 to 5' using errcode = '23514';
    end if;
    v_overall_rating := (p_criteria->>'rating')::smallint;
  elsif (v_role = 'client' and (
      (select count(*) from jsonb_object_keys(p_criteria)) <> 3
      or coalesce(p_criteria->>'qualityOfWork' !~ '^[1-5]$', true)
      or coalesce(p_criteria->>'communication' !~ '^[1-5]$', true)
      or coalesce(p_criteria->>'meetingDeadline' !~ '^[1-5]$', true)))
    or (v_role = 'developer' and (
      (select count(*) from jsonb_object_keys(p_criteria)) <> 3
      or coalesce(p_criteria->>'clarityOfBrief' !~ '^[1-5]$', true)
      or coalesce(p_criteria->>'responsiveness' !~ '^[1-5]$', true)
      or coalesce(p_criteria->>'respectingScope' !~ '^[1-5]$', true)))
  then
    raise exception 'Each required criterion must be an integer from 1 to 5' using errcode = '23514';
  end if;

  select nullif(trim(display_name), '') into v_reviewer_name from public.profiles where id = auth.uid();
  if v_reviewer_name is null then raise exception 'A profile name is required' using errcode = '23514'; end if;
  v_reviewer_initials := upper(left(split_part(v_reviewer_name, ' ', 1), 1)
    || coalesce(left(nullif(split_part(v_reviewer_name, ' ', 2), ''), 1), ''));
  v_title := coalesce(nullif(v_state #>> '{room,proposal,name}', ''), 'Completed agreement');
  v_deadline := nullif(v_state #>> '{room,proposal,deadline}', '')::date;
  v_delivered_at := nullif(v_state #>> '{room,handover,at}', '')::date;
  if v_role = 'client' and v_deadline is not null and v_delivered_at is not null then
    v_badge := case when v_delivered_at <= v_deadline then 'Delivered on time'
      else 'Delivered ' || (v_delivered_at - v_deadline)::text || ' days late' end;
  end if;

  insert into public.agreement_reviews (
    agreement_id, reviewer_id, reviewee_id, reviewer_role, reviewee_role, direction,
    overall_rating, quality_of_work, communication, meeting_deadline, clarity_of_brief,
    responsiveness, respecting_scope, comment, source, reviewer_name, reviewer_initials,
    project_title, delivery_badge, status
  ) values (
    p_agreement_id, auth.uid(), v_reviewee_id, v_role,
    case when v_role = 'client' then 'developer' else 'client' end,
    case when v_role = 'client' then 'client_to_developer' else 'developer_to_client' end,
    v_overall_rating,
    case when v_role = 'client' and v_overall_rating is null
      then (p_criteria->>'qualityOfWork')::smallint end,
    case when v_role = 'client' and v_overall_rating is null
      then (p_criteria->>'communication')::smallint end,
    case when v_role = 'client' and v_overall_rating is null
      then (p_criteria->>'meetingDeadline')::smallint end,
    case when v_role = 'developer' and v_overall_rating is null
      then (p_criteria->>'clarityOfBrief')::smallint end,
    case when v_role = 'developer' and v_overall_rating is null
      then (p_criteria->>'responsiveness')::smallint end,
    case when v_role = 'developer' and v_overall_rating is null
      then (p_criteria->>'respectingScope')::smallint end,
    trim(coalesce(p_comment, '')), 'agreement', v_reviewer_name, v_reviewer_initials,
    v_title, v_badge, 'hidden'
  ) returning id into v_review_id;

  v_counterpart_id := v_reviewee_id;
  if v_counterpart_submitted then
    update public.agreement_reviews
      set status = 'published', published_at = now()
      where agreement_id = p_agreement_id and reviewer_id = v_counterpart_id and status = 'hidden';
    update public.agreement_reviews set status = 'published', published_at = now() where id = v_review_id;
  end if;
  return v_review_id;
end;
$$;

create function public.get_profile_reviews_with_timeline(
  p_profile_id uuid,
  p_profile_role text
) returns table (
  id uuid,
  reviewer_name text,
  reviewer_initials text,
  project_title text,
  rating numeric,
  text text,
  created_at timestamptz,
  quality_of_work smallint,
  communication smallint,
  meeting_deadline smallint,
  clarity_of_brief smallint,
  responsiveness smallint,
  respecting_scope smallint,
  delivery_badge text,
  reply text,
  source text,
  project_started_at date,
  project_completed_at date
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.reviewer_name, r.reviewer_initials, r.project_title,
    case when r.overall_rating is not null then r.overall_rating::numeric
      when r.source = 'legacy' then r.legacy_rating::numeric
      when r.reviewer_role = 'client'
        then (r.quality_of_work + r.communication + r.meeting_deadline)::numeric / 3
      else (r.clarity_of_brief + r.responsiveness + r.respecting_scope)::numeric / 3
    end,
    r.comment, r.published_at, r.quality_of_work, r.communication, r.meeting_deadline,
    r.clarity_of_brief, r.responsiveness, r.respecting_scope, r.delivery_badge,
    reply.comment, r.source,
    case when a.id is not null then
      coalesce(nullif(room.state #>> '{room,timeline,dpPaidAt}', '')::timestamptz, a.created_at)::date
    end,
    case when a.id is not null then review_window.opens_at::date end
  from public.agreement_reviews r
  left join public.project_agreements a on a.id = r.agreement_id
  left join public.payment_agreement_rooms room on room.agreement_id = r.agreement_id
  left join public.agreement_review_windows review_window
    on review_window.agreement_id = r.agreement_id
  left join public.agreement_review_replies reply on reply.review_id = r.id
  where r.reviewee_id = p_profile_id
    and r.reviewee_role = p_profile_role
    and r.status = 'published'
  order by r.published_at desc, r.id;
$$;

revoke all on function public.get_profile_reviews_with_timeline(uuid, text) from public, anon, authenticated;
grant execute on function public.get_profile_reviews_with_timeline(uuid, text) to anon, authenticated;

commit;
