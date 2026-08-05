-- Return the offered options too, so a coordinator can close out a phone choice from the history
-- view instead of being told to go somewhere that doesn't exist. Without the option list there is no
-- way to render "the participant picked this one".
drop function if exists public.get_my_sc_recommendations();

create or replace function public.get_my_sc_recommendations()
returns table(
  recommendation_id uuid, participant_id uuid, participant_name text,
  service_type text, service_category text, options jsonb, options_count integer,
  affiliated_options_count integer, disclosure_shown boolean, options_reasoning text,
  ai_quality_verdict text, ai_quality_score numeric,
  selected_provider_id uuid, selected_provider_name text, selected_affiliated boolean,
  selected_at timestamp with time zone, selection_method text, created_at timestamp with time zone
)
language sql stable security definer set search_path to 'public', 'ndis'
as $function$
  SELECT r.id, r.participant_id, c.name, r.service_type, r.service_category,
         r.options, COALESCE(jsonb_array_length(r.options), 0),
         r.affiliated_options_count, r.disclosure_shown,
         r.options_reasoning, r.ai_quality_verdict, r.ai_quality_score,
         r.participant_selected_provider_id, p.entity_name,
         CASE WHEN r.participant_selected_provider_id IS NULL THEN NULL
              ELSE public.is_provider_affiliated(r.participant_selected_provider_id) END,
         r.participant_selected_at, r.participant_selection_method, r.created_at
  FROM public.sc_recommendations r
  JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN ndis.providers p ON p.id = r.participant_selected_provider_id
  WHERE EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.user_id = auth.uid() AND m.active AND m.entity_id = r.entity_id
  )
  ORDER BY r.created_at DESC;
$function$;

comment on function public.get_my_sc_recommendations() is
  'An SC entity member reads their own entity''s recommendation history — the options offered (so a phone choice can be recorded), affiliated count, disclosure state, AI reasoning verdict, and which provider the participant chose.';

revoke all on function public.get_my_sc_recommendations() from public;
revoke all on function public.get_my_sc_recommendations() from anon;
grant execute on function public.get_my_sc_recommendations() to authenticated;
