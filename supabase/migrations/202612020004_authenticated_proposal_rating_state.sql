begin;

grant execute on function public.get_agreement_proposal_rating_states(uuid[], uuid)
  to authenticated;

commit;
