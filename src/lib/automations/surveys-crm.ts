import { triggerWorkflow } from "@/lib/workflow-trigger";

/**
 * Surveys → CRM/Notifications: When a survey receives responses,
 * trigger workflows for follow-up.
 */
export function onSurveyCompleted(
  tenantId: string,
  userId: string,
  survey: { id: string; title: string; response_count: number }
) {
  triggerWorkflow("survey_response_received", tenantId, {
    id: survey.id,
    title: survey.title,
    response_count: survey.response_count,
  }, userId);
}
