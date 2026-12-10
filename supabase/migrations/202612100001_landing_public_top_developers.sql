begin;

drop function if exists public.get_landing_featured_developers();

create function public.get_landing_featured_developers()
returns table (
  id uuid,
  display_name text,
  profile_data jsonb,
  published_portfolio_count bigint,
  views_count bigint,
  favorite_count bigint,
  rating numeric,
  rating_count integer
)
language sql
stable
security definer
set search_path = ''
as $$
  with workspace_profiles as (
    select p.id, p.account_role, p.display_name, p.profile_data, p.onboarding_complete
    from public.profiles p
    union all
    select w.user_id, w.role, w.display_name, w.profile_data, w.onboarding_complete
    from public.account_workspaces w
    join public.profiles p on p.id = w.user_id
    where w.role <> p.account_role
  ),
  developer_profiles as (
    select
      profile.id,
      coalesce(nullif(btrim(profile.display_name), ''), 'DEV-MATCH member') as display_name,
      jsonb_strip_nulls(jsonb_build_object(
        'city', profile.profile_data->'city',
        'bio', profile.profile_data->'bio',
        'specialty', profile.profile_data->'specialty',
        'specialtyOther', profile.profile_data->'specialtyOther',
        'skills', profile.profile_data->'skills',
        'availability', profile.profile_data->'availability'
      )) as profile_data
    from workspace_profiles profile
    where profile.account_role = 'dev'
      and profile.onboarding_complete = true
  ),
  portfolio_metrics as (
    select
      project.owner_id,
      count(distinct project.id)::bigint as published_portfolio_count,
      count(project_view.project_id)::bigint as views_count
    from public.projects project
    left join public.project_views project_view on project_view.project_id = project.id
    where project.project_kind = 'portfolio'
      and project.status = 'published'
    group by project.owner_id
  ),
  favorite_metrics as (
    select favorite.item_id, count(*)::bigint as favorite_count
    from public.favorites favorite
    where favorite.item_type = 'developer'
      and favorite.workspace_role = 'client'
    group by favorite.item_id
  ),
  rating_metrics as (
    select rating.user_id, rating.review_count, rating.overall_rating
    from public.get_public_review_aggregates(
      (select coalesce(array_agg(profile.id), '{}'::uuid[]) from developer_profiles profile),
      'developer'
    ) rating
  )
  select
    developer.id,
    developer.display_name,
    developer.profile_data,
    coalesce(portfolio.published_portfolio_count, 0)::bigint,
    coalesce(portfolio.views_count, 0)::bigint,
    coalesce(favorite.favorite_count, 0)::bigint,
    rating.overall_rating,
    coalesce(rating.review_count, 0)::integer
  from developer_profiles developer
  left join portfolio_metrics portfolio on portfolio.owner_id = developer.id
  left join favorite_metrics favorite on favorite.item_id = developer.id::text
  left join rating_metrics rating on rating.user_id = developer.id
  order by
    rating.overall_rating desc nulls last,
    coalesce(portfolio.views_count, 0) desc,
    coalesce(favorite.favorite_count, 0) desc,
    developer.display_name,
    developer.id
  limit 4;
$$;

revoke all on function public.get_landing_featured_developers() from public, anon, authenticated;
grant execute on function public.get_landing_featured_developers() to anon, authenticated;

commit;
