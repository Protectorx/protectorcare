-- Aged-care SIRS: extend the shared is_reportable_incident test with the SIRS taxonomy so aged-care
-- incidents route to the SIRS regulator. route_incident_to_regulator already maps program aged_care →
-- regulator 'sirs' with P1-24h / P2-30day timers; this just makes the SIRS-specific incident types
-- trigger that path. Reuse-first: aged care flows through the SAME incidents → routing →
-- regulatory_notifications → RegulatoryNotifications page chain as NDIS, no new component.
-- Adds only the SIRS types not already covered (unexpected_death, unexplained_absence,
-- psychological_abuse, financial_abuse). Segment-agnostic (reportable in both schemes).
CREATE OR REPLACE FUNCTION public.is_reportable_incident(_type text, _severity text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT _severity IN ('high','critical','serious')
    OR _type IN ('death','serious_injury','abuse','neglect','assault',
      'missing_child','missing_person','sexual_misconduct',
      'restrictive_practice','medication_error','unauthorised_use_of_restraint',
      'unexpected_death','unexplained_absence','psychological_abuse','financial_abuse');
$function$;
