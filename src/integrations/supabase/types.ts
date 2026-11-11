export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      accounting_connections: {
        Row: {
          access_token: string | null
          connected_at: string | null
          connected_by: string | null
          created_at: string
          external_org_id: string | null
          id: string
          last_error: string | null
          last_sync_at: string | null
          last_sync_summary: Json | null
          org_name: string | null
          provider: string
          provider_meta: Json
          refresh_token: string | null
          scopes: string | null
          status: string
          tenant_id: string
          token_expires_at: string | null
          updated_at: string
        }
        Insert: {
          access_token?: string | null
          connected_at?: string | null
          connected_by?: string | null
          created_at?: string
          external_org_id?: string | null
          id?: string
          last_error?: string | null
          last_sync_at?: string | null
          last_sync_summary?: Json | null
          org_name?: string | null
          provider: string
          provider_meta?: Json
          refresh_token?: string | null
          scopes?: string | null
          status?: string
          tenant_id: string
          token_expires_at?: string | null
          updated_at?: string
        }
        Update: {
          access_token?: string | null
          connected_at?: string | null
          connected_by?: string | null
          created_at?: string
          external_org_id?: string | null
          id?: string
          last_error?: string | null
          last_sync_at?: string | null
          last_sync_summary?: Json | null
          org_name?: string | null
          provider?: string
          provider_meta?: Json
          refresh_token?: string | null
          scopes?: string | null
          status?: string
          tenant_id?: string
          token_expires_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "accounting_connections_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      accounting_oauth_states: {
        Row: {
          code_verifier: string | null
          created_at: string
          created_by: string | null
          provider: string
          state: string
          tenant_id: string
        }
        Insert: {
          code_verifier?: string | null
          created_at?: string
          created_by?: string | null
          provider: string
          state: string
          tenant_id: string
        }
        Update: {
          code_verifier?: string | null
          created_at?: string
          created_by?: string | null
          provider?: string
          state?: string
          tenant_id?: string
        }
        Relationships: []
      }
      activities: {
        Row: {
          activity_type: string
          assigned_to: string | null
          created_at: string
          created_by: string | null
          detail: string | null
          done: boolean
          due_date: string | null
          entity_id: string
          entity_type: string
          id: string
          summary: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          activity_type?: string
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          detail?: string | null
          done?: boolean
          due_date?: string | null
          entity_id: string
          entity_type: string
          id?: string
          summary: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          activity_type?: string
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          detail?: string | null
          done?: boolean
          due_date?: string | null
          entity_id?: string
          entity_type?: string
          id?: string
          summary?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "activities_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      adm_register: {
        Row: {
          active: boolean
          decision_kind: string
          feature_key: string
          feature_label: string
          id: string
          notes: string | null
          personal_information: string
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          active?: boolean
          decision_kind: string
          feature_key: string
          feature_label: string
          id?: string
          notes?: string | null
          personal_information: string
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active?: boolean
          decision_kind?: string
          feature_key?: string
          feature_label?: string
          id?: string
          notes?: string | null
          personal_information?: string
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "adm_register_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      aged_care_claim_events: {
        Row: {
          claim_id: string | null
          claim_reference: string | null
          created_at: string
          created_by: string | null
          detail: Json | null
          event_type: string | null
          from_status: string | null
          id: string
          tenant_id: string
          to_status: string | null
        }
        Insert: {
          claim_id?: string | null
          claim_reference?: string | null
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string | null
          from_status?: string | null
          id?: string
          tenant_id: string
          to_status?: string | null
        }
        Update: {
          claim_id?: string | null
          claim_reference?: string | null
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string | null
          from_status?: string | null
          id?: string
          tenant_id?: string
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "aged_care_claim_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      aged_care_claims: {
        Row: {
          claim_batch_id: string | null
          claim_reference: string | null
          client_id: string | null
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          participant_contribution: number | null
          payment_amount: number | null
          payment_status: string | null
          quantity: number | null
          reconciled_at: string | null
          reject_code: string | null
          reject_reason: string | null
          service_category: string | null
          service_code: string | null
          service_date_from: string | null
          service_date_to: string | null
          service_record_id: string | null
          status: string
          submitted_at: string | null
          subsidy_amount: number | null
          tenant_id: string
          total: number | null
          unit: string | null
          unit_price: number | null
          updated_at: string
        }
        Insert: {
          claim_batch_id?: string | null
          claim_reference?: string | null
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          participant_contribution?: number | null
          payment_amount?: number | null
          payment_status?: string | null
          quantity?: number | null
          reconciled_at?: string | null
          reject_code?: string | null
          reject_reason?: string | null
          service_category?: string | null
          service_code?: string | null
          service_date_from?: string | null
          service_date_to?: string | null
          service_record_id?: string | null
          status?: string
          submitted_at?: string | null
          subsidy_amount?: number | null
          tenant_id: string
          total?: number | null
          unit?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          claim_batch_id?: string | null
          claim_reference?: string | null
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          participant_contribution?: number | null
          payment_amount?: number | null
          payment_status?: string | null
          quantity?: number | null
          reconciled_at?: string | null
          reject_code?: string | null
          reject_reason?: string | null
          service_category?: string | null
          service_code?: string | null
          service_date_from?: string | null
          service_date_to?: string | null
          service_record_id?: string | null
          status?: string
          submitted_at?: string | null
          subsidy_amount?: number | null
          tenant_id?: string
          total?: number | null
          unit?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "aged_care_claims_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "aged_care_claims_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_actions: {
        Row: {
          action_type: string
          agent_id: string
          created_at: string
          entity_id: string | null
          entity_type: string | null
          execution_trace_id: string | null
          id: string
          idempotency_key: string | null
          payload: Json
          result: Json | null
          session_id: string | null
          status: string
          tenant_id: string
        }
        Insert: {
          action_type: string
          agent_id: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          execution_trace_id?: string | null
          id?: string
          idempotency_key?: string | null
          payload?: Json
          result?: Json | null
          session_id?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          action_type?: string
          agent_id?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          execution_trace_id?: string | null
          id?: string
          idempotency_key?: string | null
          payload?: Json
          result?: Json | null
          session_id?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_actions_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_actions_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "agent_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_actions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_approvals: {
        Row: {
          action_description: string
          action_type: string
          agent_id: string
          created_at: string
          id: string
          payload: Json
          plan_id: string | null
          review_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          risk_level: string
          status: string
          tenant_id: string
        }
        Insert: {
          action_description: string
          action_type: string
          agent_id: string
          created_at?: string
          id?: string
          payload?: Json
          plan_id?: string | null
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          risk_level?: string
          status?: string
          tenant_id: string
        }
        Update: {
          action_description?: string
          action_type?: string
          agent_id?: string
          created_at?: string
          id?: string
          payload?: Json
          plan_id?: string | null
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          risk_level?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_approvals_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_approvals_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "agent_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_approvals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_memory: {
        Row: {
          agent_id: string
          category: string | null
          confidence: number
          content: string
          created_at: string
          id: string
          memory_type: string
          metadata: Json
          tenant_id: string
          updated_at: string
          usage_count: number
        }
        Insert: {
          agent_id: string
          category?: string | null
          confidence?: number
          content: string
          created_at?: string
          id?: string
          memory_type?: string
          metadata?: Json
          tenant_id: string
          updated_at?: string
          usage_count?: number
        }
        Update: {
          agent_id?: string
          category?: string | null
          confidence?: number
          content?: string
          created_at?: string
          id?: string
          memory_type?: string
          metadata?: Json
          tenant_id?: string
          updated_at?: string
          usage_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_memory_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_memory_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_messages: {
        Row: {
          created_at: string
          from_agent_id: string
          id: string
          is_read: boolean
          message_type: string
          payload: Json
          subject: string | null
          tenant_id: string
          to_agent_id: string
        }
        Insert: {
          created_at?: string
          from_agent_id: string
          id?: string
          is_read?: boolean
          message_type?: string
          payload?: Json
          subject?: string | null
          tenant_id: string
          to_agent_id: string
        }
        Update: {
          created_at?: string
          from_agent_id?: string
          id?: string
          is_read?: boolean
          message_type?: string
          payload?: Json
          subject?: string | null
          tenant_id?: string
          to_agent_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_messages_from_agent_id_fkey"
            columns: ["from_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_messages_to_agent_id_fkey"
            columns: ["to_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_plans: {
        Row: {
          agent_id: string
          completed_at: string | null
          created_at: string
          current_step: number | null
          execution_trace_id: string | null
          goal: string
          id: string
          progress: number
          result: Json | null
          status: string
          steps: Json
          tenant_id: string
          updated_at: string
        }
        Insert: {
          agent_id: string
          completed_at?: string | null
          created_at?: string
          current_step?: number | null
          execution_trace_id?: string | null
          goal: string
          id?: string
          progress?: number
          result?: Json | null
          status?: string
          steps?: Json
          tenant_id: string
          updated_at?: string
        }
        Update: {
          agent_id?: string
          completed_at?: string | null
          created_at?: string
          current_step?: number | null
          execution_trace_id?: string | null
          goal?: string
          id?: string
          progress?: number
          result?: Json | null
          status?: string
          steps?: Json
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_plans_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_plans_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_pricing: {
        Row: {
          action_type: string
          cost: number
          created_at: string
        }
        Insert: {
          action_type: string
          cost?: number
          created_at?: string
        }
        Update: {
          action_type?: string
          cost?: number
          created_at?: string
        }
        Relationships: []
      }
      agent_scores: {
        Row: {
          agent_id: string
          context: Json | null
          created_at: string
          id: string
          metric: string
          tenant_id: string
          value: number
        }
        Insert: {
          agent_id: string
          context?: Json | null
          created_at?: string
          id?: string
          metric: string
          tenant_id: string
          value?: number
        }
        Update: {
          agent_id?: string
          context?: Json | null
          created_at?: string
          id?: string
          metric?: string
          tenant_id?: string
          value?: number
        }
        Relationships: [
          {
            foreignKeyName: "agent_scores_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_scores_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_sessions: {
        Row: {
          client_id: string | null
          context: Json | null
          conversation: Json[] | null
          created_at: string
          id: string
          status: Database["public"]["Enums"]["agent_session_status"]
          tenant_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          client_id?: string | null
          context?: Json | null
          conversation?: Json[] | null
          created_at?: string
          id?: string
          status?: Database["public"]["Enums"]["agent_session_status"]
          tenant_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          client_id?: string | null
          context?: Json | null
          conversation?: Json[] | null
          created_at?: string
          id?: string
          status?: Database["public"]["Enums"]["agent_session_status"]
          tenant_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agent_usage_logs: {
        Row: {
          action_type: string
          agent_id: string
          cost: number
          created_at: string
          id: string
          metadata: Json | null
          tenant_id: string
        }
        Insert: {
          action_type: string
          agent_id: string
          cost?: number
          created_at?: string
          id?: string
          metadata?: Json | null
          tenant_id: string
        }
        Update: {
          action_type?: string
          agent_id?: string
          cost?: number
          created_at?: string
          id?: string
          metadata?: Json | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "agent_usage_logs_agent_id_fkey"
            columns: ["agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "agent_usage_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      agents: {
        Row: {
          allowed_actions: Json | null
          allowed_entities: Json | null
          config: Json
          created_at: string
          created_by: string | null
          error_count: number
          error_rate: number
          id: string
          is_paused: boolean
          name: string
          state: Json | null
          status: string
          tenant_id: string
          type: string
          updated_at: string
        }
        Insert: {
          allowed_actions?: Json | null
          allowed_entities?: Json | null
          config?: Json
          created_at?: string
          created_by?: string | null
          error_count?: number
          error_rate?: number
          id?: string
          is_paused?: boolean
          name: string
          state?: Json | null
          status?: string
          tenant_id: string
          type?: string
          updated_at?: string
        }
        Update: {
          allowed_actions?: Json | null
          allowed_entities?: Json | null
          config?: Json
          created_at?: string
          created_by?: string | null
          error_count?: number
          error_rate?: number
          id?: string
          is_paused?: boolean
          name?: string
          state?: Json | null
          status?: string
          tenant_id?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "agents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_conversations: {
        Row: {
          created_at: string
          id: string
          messages: Json
          tenant_id: string
          title: string
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          messages?: Json
          tenant_id: string
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          messages?: Json
          tenant_id?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_conversations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_extraction_feedback: {
        Row: {
          action: string
          care_plan_id: string | null
          confidence: number | null
          created_at: string
          created_by: string | null
          fields_changed: number | null
          fields_reviewed: number | null
          flow: string
          id: string
          notes: string | null
          tenant_id: string
        }
        Insert: {
          action: string
          care_plan_id?: string | null
          confidence?: number | null
          created_at?: string
          created_by?: string | null
          fields_changed?: number | null
          fields_reviewed?: number | null
          flow: string
          id?: string
          notes?: string | null
          tenant_id: string
        }
        Update: {
          action?: string
          care_plan_id?: string | null
          confidence?: number | null
          created_at?: string
          created_by?: string | null
          fields_changed?: number | null
          fields_reviewed?: number | null
          flow?: string
          id?: string
          notes?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      ai_field_corrections: {
        Row: {
          ai_value: string | null
          created_at: string
          created_by: string | null
          field_confidence: number | null
          field_path: string
          flow: string
          human_value: string | null
          id: string
          is_clinical: boolean
          ref_id: string | null
          tenant_id: string
          was_changed: boolean
        }
        Insert: {
          ai_value?: string | null
          created_at?: string
          created_by?: string | null
          field_confidence?: number | null
          field_path: string
          flow: string
          human_value?: string | null
          id?: string
          is_clinical?: boolean
          ref_id?: string | null
          tenant_id: string
          was_changed: boolean
        }
        Update: {
          ai_value?: string | null
          created_at?: string
          created_by?: string | null
          field_confidence?: number | null
          field_path?: string
          flow?: string
          human_value?: string | null
          id?: string
          is_clinical?: boolean
          ref_id?: string | null
          tenant_id?: string
          was_changed?: boolean
        }
        Relationships: []
      }
      an_acc_class_nwau: {
        Row: {
          classification: number
          id: string
          nwau_weight: number
          rate_id: string
        }
        Insert: {
          classification: number
          id?: string
          nwau_weight: number
          rate_id: string
        }
        Update: {
          classification?: number
          id?: string
          nwau_weight?: number
          rate_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "an_acc_class_nwau_rate_id_fkey"
            columns: ["rate_id"]
            isOneToOne: false
            referencedRelation: "an_acc_rates"
            referencedColumns: ["id"]
          },
        ]
      }
      an_acc_rates: {
        Row: {
          an_acc_price_per_nwau: number
          base_care_tariff_nwau: number | null
          created_at: string
          effective_from: string
          effective_to: string | null
          id: string
          source: string | null
        }
        Insert: {
          an_acc_price_per_nwau: number
          base_care_tariff_nwau?: number | null
          created_at?: string
          effective_from: string
          effective_to?: string | null
          id?: string
          source?: string | null
        }
        Update: {
          an_acc_price_per_nwau?: number
          base_care_tariff_nwau?: number | null
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          source?: string | null
        }
        Relationships: []
      }
      api_access_tokens: {
        Row: {
          api_client_id: string
          created_at: string
          expires_at: string
          id: string
          is_sandbox: boolean
          scopes: string[]
          tenant_id: string
          token_hash: string
        }
        Insert: {
          api_client_id: string
          created_at?: string
          expires_at: string
          id?: string
          is_sandbox?: boolean
          scopes: string[]
          tenant_id: string
          token_hash: string
        }
        Update: {
          api_client_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          is_sandbox?: boolean
          scopes?: string[]
          tenant_id?: string
          token_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_access_tokens_api_client_id_fkey"
            columns: ["api_client_id"]
            isOneToOne: false
            referencedRelation: "api_clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "api_access_tokens_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      api_clients: {
        Row: {
          client_id: string
          created_at: string
          created_by: string | null
          id: string
          is_sandbox: boolean
          last_used_at: string | null
          name: string
          revoked_at: string | null
          scopes: string[]
          secret_hash: string
          tenant_id: string
        }
        Insert: {
          client_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          is_sandbox?: boolean
          last_used_at?: string | null
          name: string
          revoked_at?: string | null
          scopes?: string[]
          secret_hash: string
          tenant_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          is_sandbox?: boolean
          last_used_at?: string | null
          name?: string
          revoked_at?: string | null
          scopes?: string[]
          secret_hash?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_clients_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      api_idempotency_keys: {
        Row: {
          api_client_id: string
          created_at: string
          endpoint: string
          idem_key: string
          response_body: Json
          response_status: number
          tenant_id: string
        }
        Insert: {
          api_client_id: string
          created_at?: string
          endpoint: string
          idem_key: string
          response_body?: Json
          response_status: number
          tenant_id: string
        }
        Update: {
          api_client_id?: string
          created_at?: string
          endpoint?: string
          idem_key?: string
          response_body?: Json
          response_status?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_idempotency_keys_api_client_id_fkey"
            columns: ["api_client_id"]
            isOneToOne: false
            referencedRelation: "api_clients"
            referencedColumns: ["id"]
          },
        ]
      }
      api_request_log: {
        Row: {
          api_client_id: string | null
          created_at: string
          id: number
          method: string | null
          path: string | null
          status: number | null
          tenant_id: string | null
        }
        Insert: {
          api_client_id?: string | null
          created_at?: string
          id?: never
          method?: string | null
          path?: string | null
          status?: number | null
          tenant_id?: string | null
        }
        Update: {
          api_client_id?: string | null
          created_at?: string
          id?: never
          method?: string | null
          path?: string | null
          status?: number | null
          tenant_id?: string | null
        }
        Relationships: []
      }
      app_installations: {
        Row: {
          app_id: string
          config: Json | null
          id: string
          installed_at: string
          installed_by: string | null
          is_active: boolean
          tenant_id: string
        }
        Insert: {
          app_id: string
          config?: Json | null
          id?: string
          installed_at?: string
          installed_by?: string | null
          is_active?: boolean
          tenant_id: string
        }
        Update: {
          app_id?: string
          config?: Json | null
          id?: string
          installed_at?: string
          installed_by?: string | null
          is_active?: boolean
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_installations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      applicants: {
        Row: {
          created_at: string
          created_by: string | null
          email: string | null
          id: string
          job_position_id: string | null
          name: string
          notes: string | null
          phone: string | null
          rating: number | null
          resume_path: string | null
          source: string | null
          stage: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          job_position_id?: string | null
          name: string
          notes?: string | null
          phone?: string | null
          rating?: number | null
          resume_path?: string | null
          source?: string | null
          stage?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          job_position_id?: string | null
          name?: string
          notes?: string | null
          phone?: string | null
          rating?: number | null
          resume_path?: string | null
          source?: string | null
          stage?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "applicants_job_position_id_fkey"
            columns: ["job_position_id"]
            isOneToOne: false
            referencedRelation: "job_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "applicants_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      appointment_types: {
        Row: {
          created_at: string
          duration_minutes: number
          id: string
          is_active: boolean
          is_online: boolean
          location: string | null
          name: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          duration_minutes?: number
          id?: string
          is_active?: boolean
          is_online?: boolean
          location?: string | null
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          duration_minutes?: number
          id?: string
          is_active?: boolean
          is_online?: boolean
          location?: string | null
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "appointment_types_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      appraisals: {
        Row: {
          appraisal_date: string
          created_at: string
          employee_id: string
          goals: string | null
          id: string
          improvements: string | null
          notes: string | null
          rating: number | null
          reviewer_id: string | null
          status: string
          strengths: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          appraisal_date?: string
          created_at?: string
          employee_id: string
          goals?: string | null
          id?: string
          improvements?: string | null
          notes?: string | null
          rating?: number | null
          reviewer_id?: string | null
          status?: string
          strengths?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          appraisal_date?: string
          created_at?: string
          employee_id?: string
          goals?: string | null
          id?: string
          improvements?: string | null
          notes?: string | null
          rating?: number | null
          reviewer_id?: string | null
          status?: string
          strengths?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "appraisals_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "appraisals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_instances: {
        Row: {
          created_at: string
          created_by: string | null
          current_step: number
          entity_id: string | null
          entity_type: string
          history: Json
          id: string
          last_reminder_at: string | null
          sla_deadline: string | null
          status: string
          steps: Json | null
          subject: string | null
          tenant_id: string
          updated_at: string
          workflow_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          current_step?: number
          entity_id?: string | null
          entity_type: string
          history?: Json
          id?: string
          last_reminder_at?: string | null
          sla_deadline?: string | null
          status?: string
          steps?: Json | null
          subject?: string | null
          tenant_id: string
          updated_at?: string
          workflow_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          current_step?: number
          entity_id?: string | null
          entity_type?: string
          history?: Json
          id?: string
          last_reminder_at?: string | null
          sla_deadline?: string | null
          status?: string
          steps?: Json | null
          subject?: string | null
          tenant_id?: string
          updated_at?: string
          workflow_id?: string
        }
        Relationships: []
      }
      approval_requests: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          created_at: string
          description: string | null
          entity_id: string | null
          entity_type: string | null
          id: string
          request_type: string
          requested_by: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          description?: string | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          request_type?: string
          requested_by?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          description?: string | null
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          request_type?: string
          requested_by?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "approval_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      approval_workflows: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          entity_type: string
          id: string
          name: string
          steps: Json
          tenant_id: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          entity_type: string
          id?: string
          name: string
          steps?: Json
          tenant_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          entity_type?: string
          id?: string
          name?: string
          steps?: Json
          tenant_id?: string
        }
        Relationships: []
      }
      attendances: {
        Row: {
          check_in: string
          check_out: string | null
          created_at: string
          employee_id: string
          id: string
          notes: string | null
          tenant_id: string
          worked_hours: number | null
        }
        Insert: {
          check_in?: string
          check_out?: string | null
          created_at?: string
          employee_id: string
          id?: string
          notes?: string | null
          tenant_id: string
          worked_hours?: number | null
        }
        Update: {
          check_in?: string
          check_out?: string | null
          created_at?: string
          employee_id?: string
          id?: string
          notes?: string | null
          tenant_id?: string
          worked_hours?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "attendances_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "attendances_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_chain_anchors: {
        Row: {
          anchored_at: string
          first_break_seq: number | null
          hashed_entries: number
          head_hash: string
          head_seq: number
          id: string
          tenant_id: string
          unhashed_entries: number
          verified_ok: boolean
        }
        Insert: {
          anchored_at?: string
          first_break_seq?: number | null
          hashed_entries: number
          head_hash: string
          head_seq: number
          id?: string
          tenant_id: string
          unhashed_entries?: number
          verified_ok: boolean
        }
        Update: {
          anchored_at?: string
          first_break_seq?: number | null
          hashed_entries?: number
          head_hash?: string
          head_seq?: number
          id?: string
          tenant_id?: string
          unhashed_entries?: number
          verified_ok?: boolean
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          action: string
          chain_seq: number | null
          created_at: string
          entity_id: string | null
          entity_type: string
          entry_hash: string | null
          id: string
          ip_address: string | null
          new_data: Json | null
          old_data: Json | null
          prev_hash: string | null
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          action: string
          chain_seq?: number | null
          created_at?: string
          entity_id?: string | null
          entity_type: string
          entry_hash?: string | null
          id?: string
          ip_address?: string | null
          new_data?: Json | null
          old_data?: Json | null
          prev_hash?: string | null
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          action?: string
          chain_seq?: number | null
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          entry_hash?: string | null
          id?: string
          ip_address?: string | null
          new_data?: Json | null
          old_data?: Json | null
          prev_hash?: string | null
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_notes: {
        Row: {
          assignment_id: string
          auditor_note: string
          auditor_reviewed_at: string | null
          created_at: string
          created_by: string
          finding: string
          id: string
          provider_response: string | null
          provider_response_at: string | null
          provider_response_by: string | null
          provider_response_status: string | null
          section_key: string
          target_id: string | null
          target_type: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assignment_id: string
          auditor_note: string
          auditor_reviewed_at?: string | null
          created_at?: string
          created_by: string
          finding?: string
          id?: string
          provider_response?: string | null
          provider_response_at?: string | null
          provider_response_by?: string | null
          provider_response_status?: string | null
          section_key: string
          target_id?: string | null
          target_type?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assignment_id?: string
          auditor_note?: string
          auditor_reviewed_at?: string | null
          created_at?: string
          created_by?: string
          finding?: string
          id?: string
          provider_response?: string | null
          provider_response_at?: string | null
          provider_response_by?: string | null
          provider_response_status?: string | null
          section_key?: string
          target_id?: string | null
          target_type?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_notes_assignment_id_fkey"
            columns: ["assignment_id"]
            isOneToOne: false
            referencedRelation: "auditor_assignments"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_results: {
        Row: {
          auditor_user_id: string | null
          completed_at: string
          created_at: string
          follow_up_date: string | null
          follow_up_required: boolean
          id: string
          notes: string
          result: string
          section_summary: Json
          shift_id: string | null
          tenant_id: string
        }
        Insert: {
          auditor_user_id?: string | null
          completed_at?: string
          created_at?: string
          follow_up_date?: string | null
          follow_up_required?: boolean
          id?: string
          notes: string
          result: string
          section_summary?: Json
          shift_id?: string | null
          tenant_id: string
        }
        Update: {
          auditor_user_id?: string | null
          completed_at?: string
          created_at?: string
          follow_up_date?: string | null
          follow_up_required?: boolean
          id?: string
          notes?: string
          result?: string
          section_summary?: Json
          shift_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_results_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_results_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_section_reviews: {
        Row: {
          audit_result_id: string
          auditor_notes: string | null
          compliance_status: string
          created_at: string
          created_by: string | null
          id: string
          section_name: string
        }
        Insert: {
          audit_result_id: string
          auditor_notes?: string | null
          compliance_status: string
          created_at?: string
          created_by?: string | null
          id?: string
          section_name: string
        }
        Update: {
          audit_result_id?: string
          auditor_notes?: string | null
          compliance_status?: string
          created_at?: string
          created_by?: string | null
          id?: string
          section_name?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_section_reviews_audit_result_id_fkey"
            columns: ["audit_result_id"]
            isOneToOne: false
            referencedRelation: "audit_results"
            referencedColumns: ["id"]
          },
        ]
      }
      auditor_assignments: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          assigned_at: string
          assigned_by: string | null
          auditor_user_id: string
          confirmed_by: string | null
          created_at: string
          expires_at: string | null
          first_signed_in_at: string | null
          id: string
          result: string | null
          result_confirmed_at: string | null
          result_notes: string | null
          result_submitted_at: string | null
          result_submitted_by: string | null
          status: string
          tenant_id: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          assigned_at?: string
          assigned_by?: string | null
          auditor_user_id: string
          confirmed_by?: string | null
          created_at?: string
          expires_at?: string | null
          first_signed_in_at?: string | null
          id?: string
          result?: string | null
          result_confirmed_at?: string | null
          result_notes?: string | null
          result_submitted_at?: string | null
          result_submitted_by?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          assigned_at?: string
          assigned_by?: string | null
          auditor_user_id?: string
          confirmed_by?: string | null
          created_at?: string
          expires_at?: string | null
          first_signed_in_at?: string | null
          id?: string
          result?: string | null
          result_confirmed_at?: string | null
          result_notes?: string | null
          result_submitted_at?: string | null
          result_submitted_by?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "auditor_assignments_auditor_user_id_profiles_fkey"
            columns: ["auditor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "auditor_assignments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_logs: {
        Row: {
          chain_name: string
          created_at: string
          error_message: string | null
          id: string
          result_data: Json | null
          status: string
          tenant_id: string
          trigger_data: Json | null
        }
        Insert: {
          chain_name: string
          created_at?: string
          error_message?: string | null
          id?: string
          result_data?: Json | null
          status?: string
          tenant_id: string
          trigger_data?: Json | null
        }
        Update: {
          chain_name?: string
          created_at?: string
          error_message?: string | null
          id?: string
          result_data?: Json | null
          status?: string
          tenant_id?: string
          trigger_data?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "automation_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      automation_rules: {
        Row: {
          action_config: Json
          action_type: string
          created_at: string
          created_by: string | null
          id: string
          is_active: boolean
          last_run_at: string | null
          name: string
          run_count: number | null
          tenant_id: string
          trigger_config: Json
          trigger_type: string
          updated_at: string
        }
        Insert: {
          action_config?: Json
          action_type?: string
          created_at?: string
          created_by?: string | null
          id?: string
          is_active?: boolean
          last_run_at?: string | null
          name: string
          run_count?: number | null
          tenant_id: string
          trigger_config?: Json
          trigger_type?: string
          updated_at?: string
        }
        Update: {
          action_config?: Json
          action_type?: string
          created_at?: string
          created_by?: string | null
          id?: string
          is_active?: boolean
          last_run_at?: string | null
          name?: string
          run_count?: number | null
          tenant_id?: string
          trigger_config?: Json
          trigger_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "automation_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_accounts: {
        Row: {
          account_name: string
          account_number: string
          balance: number
          basiq_connection_id: string | null
          bsb: string | null
          connection_status: string
          created_at: string
          created_by: string | null
          currency: string
          id: string
          is_active: boolean
          last_synced_at: string | null
          provider: string
          provider_account_id: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          account_name: string
          account_number?: string
          balance?: number
          basiq_connection_id?: string | null
          bsb?: string | null
          connection_status?: string
          created_at?: string
          created_by?: string | null
          currency?: string
          id?: string
          is_active?: boolean
          last_synced_at?: string | null
          provider?: string
          provider_account_id?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          account_name?: string
          account_number?: string
          balance?: number
          basiq_connection_id?: string | null
          bsb?: string | null
          connection_status?: string
          created_at?: string
          created_by?: string | null
          currency?: string
          id?: string
          is_active?: boolean
          last_synced_at?: string | null
          provider?: string
          provider_account_id?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_accounts_basiq_connection_id_fkey"
            columns: ["basiq_connection_id"]
            isOneToOne: false
            referencedRelation: "basiq_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_import_logs: {
        Row: {
          bank_account_id: string
          file_name: string
          id: string
          imported_at: string
          imported_by: string | null
          row_count: number
          tenant_id: string
        }
        Insert: {
          bank_account_id: string
          file_name: string
          id?: string
          imported_at?: string
          imported_by?: string | null
          row_count?: number
          tenant_id: string
        }
        Update: {
          bank_account_id?: string
          file_name?: string
          id?: string
          imported_at?: string
          imported_by?: string | null
          row_count?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_import_logs_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_import_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_sync_logs: {
        Row: {
          bank_account_id: string | null
          basiq_connection_id: string | null
          completed_at: string | null
          error_message: string | null
          id: string
          started_at: string
          status: string
          sync_type: string
          tenant_id: string
          transactions_duplicated: number
          transactions_imported: number
        }
        Insert: {
          bank_account_id?: string | null
          basiq_connection_id?: string | null
          completed_at?: string | null
          error_message?: string | null
          id?: string
          started_at?: string
          status?: string
          sync_type?: string
          tenant_id: string
          transactions_duplicated?: number
          transactions_imported?: number
        }
        Update: {
          bank_account_id?: string | null
          basiq_connection_id?: string | null
          completed_at?: string | null
          error_message?: string | null
          id?: string
          started_at?: string
          status?: string
          sync_type?: string
          tenant_id?: string
          transactions_duplicated?: number
          transactions_imported?: number
        }
        Relationships: [
          {
            foreignKeyName: "bank_sync_logs_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_sync_logs_basiq_connection_id_fkey"
            columns: ["basiq_connection_id"]
            isOneToOne: false
            referencedRelation: "basiq_connections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_sync_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_transactions: {
        Row: {
          amount: number
          bank_account_id: string
          created_at: string
          description: string
          direction: string
          external_id: string | null
          id: string
          import_batch_id: string | null
          matched_invoice_id: string | null
          matched_payment_id: string | null
          raw_data: Json | null
          reconciled_at: string | null
          reconciled_by: string | null
          reference: string | null
          status: string
          tenant_id: string
          transaction_date: string
        }
        Insert: {
          amount?: number
          bank_account_id: string
          created_at?: string
          description?: string
          direction?: string
          external_id?: string | null
          id?: string
          import_batch_id?: string | null
          matched_invoice_id?: string | null
          matched_payment_id?: string | null
          raw_data?: Json | null
          reconciled_at?: string | null
          reconciled_by?: string | null
          reference?: string | null
          status?: string
          tenant_id: string
          transaction_date: string
        }
        Update: {
          amount?: number
          bank_account_id?: string
          created_at?: string
          description?: string
          direction?: string
          external_id?: string | null
          id?: string
          import_batch_id?: string | null
          matched_invoice_id?: string | null
          matched_payment_id?: string | null
          raw_data?: Json | null
          reconciled_at?: string | null
          reconciled_by?: string | null
          reference?: string | null
          status?: string
          tenant_id?: string
          transaction_date?: string
        }
        Relationships: [
          {
            foreignKeyName: "bank_transactions_bank_account_id_fkey"
            columns: ["bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_matched_invoice_id_fkey"
            columns: ["matched_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_matched_payment_id_fkey"
            columns: ["matched_payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_transactions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      basiq_connections: {
        Row: {
          basiq_user_id: string
          connection_id: string
          created_at: string
          id: string
          institution_logo: string | null
          institution_name: string | null
          last_synced_at: string | null
          status: string
          sync_error: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          basiq_user_id: string
          connection_id: string
          created_at?: string
          id?: string
          institution_logo?: string | null
          institution_name?: string | null
          last_synced_at?: string | null
          status?: string
          sync_error?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          basiq_user_id?: string
          connection_id?: string
          created_at?: string
          id?: string
          institution_logo?: string | null
          institution_name?: string | null
          last_synced_at?: string | null
          status?: string
          sync_error?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "basiq_connections_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      behaviour_support_plans: {
        Row: {
          client_id: string
          comprehensive_due: string | null
          comprehensive_lodged_at: string | null
          created_at: string
          created_by: string | null
          engaged_on: string
          id: string
          interim_due: string | null
          interim_lodged_at: string | null
          notes: string | null
          practitioner_contact: string | null
          practitioner_name: string | null
          review_due: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          comprehensive_due?: string | null
          comprehensive_lodged_at?: string | null
          created_at?: string
          created_by?: string | null
          engaged_on?: string
          id?: string
          interim_due?: string | null
          interim_lodged_at?: string | null
          notes?: string | null
          practitioner_contact?: string | null
          practitioner_name?: string | null
          review_due?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          comprehensive_due?: string | null
          comprehensive_lodged_at?: string | null
          created_at?: string
          created_by?: string | null
          engaged_on?: string
          id?: string
          interim_due?: string | null
          interim_lodged_at?: string | null
          notes?: string | null
          practitioner_contact?: string | null
          practitioner_name?: string | null
          review_due?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "behaviour_support_plans_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "behaviour_support_plans_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      bill_of_materials: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          is_active: boolean
          name: string
          notes: string | null
          product_id: string
          quantity: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          product_id: string
          quantity?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          product_id?: string
          quantity?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bill_of_materials_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bill_of_materials_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      billing_snapshots: {
        Row: {
          breakdown: Json
          created_at: string
          id: string
          locked: boolean
          period_end: string
          period_start: string
          tenant_id: string
          total_amount: number
        }
        Insert: {
          breakdown?: Json
          created_at?: string
          id?: string
          locked?: boolean
          period_end: string
          period_start: string
          tenant_id: string
          total_amount?: number
        }
        Update: {
          breakdown?: Json
          created_at?: string
          id?: string
          locked?: boolean
          period_end?: string
          period_start?: string
          tenant_id?: string
          total_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "billing_snapshots_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      blog_posts: {
        Row: {
          author_id: string | null
          category: string | null
          content: string | null
          cover_image: string | null
          created_at: string
          deleted_at: string | null
          excerpt: string | null
          id: string
          is_published: boolean
          published_at: string | null
          slug: string | null
          tags: string[] | null
          tenant_id: string
          title: string
          updated_at: string
          views: number | null
        }
        Insert: {
          author_id?: string | null
          category?: string | null
          content?: string | null
          cover_image?: string | null
          created_at?: string
          deleted_at?: string | null
          excerpt?: string | null
          id?: string
          is_published?: boolean
          published_at?: string | null
          slug?: string | null
          tags?: string[] | null
          tenant_id: string
          title: string
          updated_at?: string
          views?: number | null
        }
        Update: {
          author_id?: string | null
          category?: string | null
          content?: string | null
          cover_image?: string | null
          created_at?: string
          deleted_at?: string | null
          excerpt?: string | null
          id?: string
          is_published?: boolean
          published_at?: string | null
          slug?: string | null
          tags?: string[] | null
          tenant_id?: string
          title?: string
          updated_at?: string
          views?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "blog_posts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      bom_items: {
        Row: {
          bom_id: string
          created_at: string
          id: string
          product_id: string
          quantity: number
        }
        Insert: {
          bom_id: string
          created_at?: string
          id?: string
          product_id: string
          quantity?: number
        }
        Update: {
          bom_id?: string
          created_at?: string
          id?: string
          product_id?: string
          quantity?: number
        }
        Relationships: [
          {
            foreignKeyName: "bom_items_bom_id_fkey"
            columns: ["bom_id"]
            isOneToOne: false
            referencedRelation: "bill_of_materials"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bom_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      bookings: {
        Row: {
          appointment_type_id: string | null
          booker_email: string | null
          booker_name: string
          created_at: string
          end_time: string
          id: string
          notes: string | null
          partner_id: string | null
          start_time: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          appointment_type_id?: string | null
          booker_email?: string | null
          booker_name: string
          created_at?: string
          end_time: string
          id?: string
          notes?: string | null
          partner_id?: string | null
          start_time: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          appointment_type_id?: string | null
          booker_email?: string | null
          booker_name?: string
          created_at?: string
          end_time?: string
          id?: string
          notes?: string | null
          partner_id?: string | null
          start_time?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "bookings_appointment_type_id_fkey"
            columns: ["appointment_type_id"]
            isOneToOne: false
            referencedRelation: "appointment_types"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bookings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      budget_ledger: {
        Row: {
          amount: number
          balance_after: number | null
          client_id: string
          created_at: string
          created_by: string | null
          description: string | null
          entry_type: string
          execution_trace_id: string | null
          funding_bucket_id: string | null
          id: string
          idempotency_key: string | null
          invoice_id: string | null
          is_demo_data: boolean
          shift_id: string | null
          source_id: string | null
          source_type: string | null
          tenant_id: string
        }
        Insert: {
          amount: number
          balance_after?: number | null
          client_id: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          entry_type: string
          execution_trace_id?: string | null
          funding_bucket_id?: string | null
          id?: string
          idempotency_key?: string | null
          invoice_id?: string | null
          is_demo_data?: boolean
          shift_id?: string | null
          source_id?: string | null
          source_type?: string | null
          tenant_id: string
        }
        Update: {
          amount?: number
          balance_after?: number | null
          client_id?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          entry_type?: string
          execution_trace_id?: string | null
          funding_bucket_id?: string | null
          id?: string
          idempotency_key?: string | null
          invoice_id?: string | null
          is_demo_data?: boolean
          shift_id?: string | null
          source_id?: string | null
          source_type?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "budget_ledger_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      business_entities: {
        Row: {
          abn: string | null
          bank_account_name: string | null
          bank_account_number: string | null
          bank_account_number_enc: string | null
          bank_bsb: string | null
          contact_email: string | null
          created_at: string
          effective_from: string
          entity_type: string
          id: string
          invited_by: string | null
          legal_name: string
          ndis_registration_id: string | null
          onboarding_status: string
          own_tenant_id: string | null
          password_set_at: string | null
          provider_id: string | null
          registered_address: string | null
          review_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          submitted_at: string | null
          tenant_id: string
          trading_name: string | null
          updated_at: string
        }
        Insert: {
          abn?: string | null
          bank_account_name?: string | null
          bank_account_number?: string | null
          bank_account_number_enc?: string | null
          bank_bsb?: string | null
          contact_email?: string | null
          created_at?: string
          effective_from?: string
          entity_type: string
          id?: string
          invited_by?: string | null
          legal_name: string
          ndis_registration_id?: string | null
          onboarding_status?: string
          own_tenant_id?: string | null
          password_set_at?: string | null
          provider_id?: string | null
          registered_address?: string | null
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submitted_at?: string | null
          tenant_id: string
          trading_name?: string | null
          updated_at?: string
        }
        Update: {
          abn?: string | null
          bank_account_name?: string | null
          bank_account_number?: string | null
          bank_account_number_enc?: string | null
          bank_bsb?: string | null
          contact_email?: string | null
          created_at?: string
          effective_from?: string
          entity_type?: string
          id?: string
          invited_by?: string | null
          legal_name?: string
          ndis_registration_id?: string | null
          onboarding_status?: string
          own_tenant_id?: string | null
          password_set_at?: string | null
          provider_id?: string | null
          registered_address?: string | null
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          trading_name?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_entities_own_tenant_id_fkey"
            columns: ["own_tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      business_entity_documents: {
        Row: {
          doc_type: string
          entity_id: string
          expires_at: string | null
          file_path: string | null
          id: string
          issued_at: string | null
          last_reminder_at: string | null
          last_reminder_window: string | null
          notes: string | null
          reference_no: string | null
          status: string
          storage_bucket: string
          tenant_id: string
          uploaded_at: string
          uploaded_by: string | null
          verified_at: string | null
          verified_by: string | null
        }
        Insert: {
          doc_type: string
          entity_id: string
          expires_at?: string | null
          file_path?: string | null
          id?: string
          issued_at?: string | null
          last_reminder_at?: string | null
          last_reminder_window?: string | null
          notes?: string | null
          reference_no?: string | null
          status?: string
          storage_bucket?: string
          tenant_id: string
          uploaded_at?: string
          uploaded_by?: string | null
          verified_at?: string | null
          verified_by?: string | null
        }
        Update: {
          doc_type?: string
          entity_id?: string
          expires_at?: string | null
          file_path?: string | null
          id?: string
          issued_at?: string | null
          last_reminder_at?: string | null
          last_reminder_window?: string | null
          notes?: string | null
          reference_no?: string | null
          status?: string
          storage_bucket?: string
          tenant_id?: string
          uploaded_at?: string
          uploaded_by?: string | null
          verified_at?: string | null
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "business_entity_documents_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
        ]
      }
      business_entity_members: {
        Row: {
          active: boolean
          created_at: string
          entity_id: string
          id: string
          role: string
          user_id: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          entity_id: string
          id?: string
          role: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          entity_id?: string
          id?: string
          role?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_entity_members_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
        ]
      }
      call_logs: {
        Row: {
          call_duration: number | null
          call_status: string
          caller_id: string | null
          contact_id: string | null
          created_at: string
          deal_id: string | null
          direction: string
          ended_at: string | null
          id: string
          notes: string | null
          phone_number: string | null
          receiver_id: string | null
          recording_url: string | null
          started_at: string
          tenant_id: string
        }
        Insert: {
          call_duration?: number | null
          call_status?: string
          caller_id?: string | null
          contact_id?: string | null
          created_at?: string
          deal_id?: string | null
          direction?: string
          ended_at?: string | null
          id?: string
          notes?: string | null
          phone_number?: string | null
          receiver_id?: string | null
          recording_url?: string | null
          started_at?: string
          tenant_id: string
        }
        Update: {
          call_duration?: number | null
          call_status?: string
          caller_id?: string | null
          contact_id?: string | null
          created_at?: string
          deal_id?: string | null
          direction?: string
          ended_at?: string | null
          id?: string
          notes?: string | null
          phone_number?: string | null
          receiver_id?: string | null
          recording_url?: string | null
          started_at?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "call_logs_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "call_logs_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "crm_deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "call_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      campaign_contacts: {
        Row: {
          campaign_id: string
          clicked_at: string | null
          created_at: string
          email: string | null
          id: string
          opened_at: string | null
          partner_id: string | null
          phone: string | null
          sent_at: string | null
          status: string
        }
        Insert: {
          campaign_id: string
          clicked_at?: string | null
          created_at?: string
          email?: string | null
          id?: string
          opened_at?: string | null
          partner_id?: string | null
          phone?: string | null
          sent_at?: string | null
          status?: string
        }
        Update: {
          campaign_id?: string
          clicked_at?: string | null
          created_at?: string
          email?: string | null
          id?: string
          opened_at?: string | null
          partner_id?: string | null
          phone?: string | null
          sent_at?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "campaign_contacts_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "email_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "campaign_contacts_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      cancellation_pay_items: {
        Row: {
          amount_estimate: number | null
          created_at: string
          employee_id: string
          fill_shift_id: string | null
          hours: number
          id: string
          payroll_run_id: string | null
          schads_snapshot: Json
          shift_date: string
          shift_id: string
          status: string
          tenant_id: string
          updated_at: string
          window_end: string
          window_start: string
        }
        Insert: {
          amount_estimate?: number | null
          created_at?: string
          employee_id: string
          fill_shift_id?: string | null
          hours: number
          id?: string
          payroll_run_id?: string | null
          schads_snapshot?: Json
          shift_date: string
          shift_id: string
          status?: string
          tenant_id: string
          updated_at?: string
          window_end: string
          window_start: string
        }
        Update: {
          amount_estimate?: number | null
          created_at?: string
          employee_id?: string
          fill_shift_id?: string | null
          hours?: number
          id?: string
          payroll_run_id?: string | null
          schads_snapshot?: Json
          shift_date?: string
          shift_id?: string
          status?: string
          tenant_id?: string
          updated_at?: string
          window_end?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "cancellation_pay_items_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_pay_items_fill_shift_id_fkey"
            columns: ["fill_shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_pay_items_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: true
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cancellation_pay_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      care_alert_log: {
        Row: {
          alert_type: string
          care_plan_id: string
          id: string
          notified_at: string
          tenant_id: string
          threshold: string
        }
        Insert: {
          alert_type: string
          care_plan_id: string
          id?: string
          notified_at?: string
          tenant_id: string
          threshold: string
        }
        Update: {
          alert_type?: string
          care_plan_id?: string
          id?: string
          notified_at?: string
          tenant_id?: string
          threshold?: string
        }
        Relationships: []
      }
      care_minute_entries: {
        Row: {
          client_id: string
          created_at: string
          en_minutes: number
          entry_date: string
          id: string
          notes: string | null
          pcw_minutes: number
          recorded_by: string | null
          rn_minutes: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          en_minutes?: number
          entry_date: string
          id?: string
          notes?: string | null
          pcw_minutes?: number
          recorded_by?: string | null
          rn_minutes?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          en_minutes?: number
          entry_date?: string
          id?: string
          notes?: string | null
          pcw_minutes?: number
          recorded_by?: string | null
          rn_minutes?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "care_minute_entries_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "care_minute_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      care_minute_targets: {
        Row: {
          an_acc_class: number | null
          created_at: string
          effective_from: string
          effective_to: string | null
          id: string
          rn_minutes_target: number
          source: string | null
          tenant_id: string
          total_minutes_target: number
        }
        Insert: {
          an_acc_class?: number | null
          created_at?: string
          effective_from: string
          effective_to?: string | null
          id?: string
          rn_minutes_target: number
          source?: string | null
          tenant_id: string
          total_minutes_target: number
        }
        Update: {
          an_acc_class?: number | null
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          rn_minutes_target?: number
          source?: string | null
          tenant_id?: string
          total_minutes_target?: number
        }
        Relationships: [
          {
            foreignKeyName: "care_minute_targets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      care_plan_goals: {
        Row: {
          care_plan_id: string
          category: string
          created_at: string
          goal_text: string
          id: string
          is_demo_data: boolean
          progress_notes: string | null
          review_status: string
          status: string
          target_date: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          care_plan_id: string
          category?: string
          created_at?: string
          goal_text: string
          id?: string
          is_demo_data?: boolean
          progress_notes?: string | null
          review_status?: string
          status?: string
          target_date?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          care_plan_id?: string
          category?: string
          created_at?: string
          goal_text?: string
          id?: string
          is_demo_data?: boolean
          progress_notes?: string | null
          review_status?: string
          status?: string
          target_date?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "care_plan_goals_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "care_plan_goals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      care_plan_supports: {
        Row: {
          allocated_amount: number
          allocated_hours: number | null
          care_plan_id: string
          created_at: string
          description: string | null
          id: string
          is_demo_data: boolean
          item_code: string | null
          review_status: string
          support_category: string
          tenant_id: string
          unit_price: number | null
          updated_at: string
        }
        Insert: {
          allocated_amount?: number
          allocated_hours?: number | null
          care_plan_id: string
          created_at?: string
          description?: string | null
          id?: string
          is_demo_data?: boolean
          item_code?: string | null
          review_status?: string
          support_category: string
          tenant_id: string
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          allocated_amount?: number
          allocated_hours?: number | null
          care_plan_id?: string
          created_at?: string
          description?: string | null
          id?: string
          is_demo_data?: boolean
          item_code?: string | null
          review_status?: string
          support_category?: string
          tenant_id?: string
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "care_plan_supports_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "care_plan_supports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      care_plans: {
        Row: {
          ai_extracted_data: Json | null
          client_id: string
          created_at: string
          created_by: string | null
          extracted_at: string | null
          extraction_confidence: number | null
          extraction_status: string | null
          hcp_level: number | null
          id: string
          is_demo_data: boolean
          management_type:
            | Database["public"]["Enums"]["plan_management_type"]
            | null
          ndis_number: string | null
          ndis_number_enc: string | null
          ndis_number_mask: string | null
          notes: string | null
          plan_end_date: string
          plan_manager: string | null
          plan_start_date: string
          plan_type: string
          review_status: string
          sah_classification: number | null
          segment: string
          status: string
          support_coordinator: string | null
          tenant_id: string
          total_budget: number
          updated_at: string
          uploaded_document_path: string | null
        }
        Insert: {
          ai_extracted_data?: Json | null
          client_id: string
          created_at?: string
          created_by?: string | null
          extracted_at?: string | null
          extraction_confidence?: number | null
          extraction_status?: string | null
          hcp_level?: number | null
          id?: string
          is_demo_data?: boolean
          management_type?:
            | Database["public"]["Enums"]["plan_management_type"]
            | null
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          notes?: string | null
          plan_end_date?: string
          plan_manager?: string | null
          plan_start_date?: string
          plan_type?: string
          review_status?: string
          sah_classification?: number | null
          segment?: string
          status?: string
          support_coordinator?: string | null
          tenant_id: string
          total_budget?: number
          updated_at?: string
          uploaded_document_path?: string | null
        }
        Update: {
          ai_extracted_data?: Json | null
          client_id?: string
          created_at?: string
          created_by?: string | null
          extracted_at?: string | null
          extraction_confidence?: number | null
          extraction_status?: string | null
          hcp_level?: number | null
          id?: string
          is_demo_data?: boolean
          management_type?:
            | Database["public"]["Enums"]["plan_management_type"]
            | null
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          notes?: string | null
          plan_end_date?: string
          plan_manager?: string | null
          plan_start_date?: string
          plan_type?: string
          review_status?: string
          sah_classification?: number | null
          segment?: string
          status?: string
          support_coordinator?: string | null
          tenant_id?: string
          total_budget?: number
          updated_at?: string
          uploaded_document_path?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "care_plans_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "care_plans_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      carer_skills: {
        Row: {
          certification_date: string | null
          created_at: string | null
          employee_id: string
          expiry_date: string | null
          id: string
          skill_type: string
          tenant_id: string
        }
        Insert: {
          certification_date?: string | null
          created_at?: string | null
          employee_id: string
          expiry_date?: string | null
          id?: string
          skill_type: string
          tenant_id: string
        }
        Update: {
          certification_date?: string | null
          created_at?: string | null
          employee_id?: string
          expiry_date?: string | null
          id?: string
          skill_type?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "carer_skills_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "carer_skills_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      cart_items: {
        Row: {
          cart_id: string
          created_at: string
          id: string
          product_id: string | null
          quantity: number
          unit_price: number
        }
        Insert: {
          cart_id: string
          created_at?: string
          id?: string
          product_id?: string | null
          quantity?: number
          unit_price?: number
        }
        Update: {
          cart_id?: string
          created_at?: string
          id?: string
          product_id?: string | null
          quantity?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "cart_items_cart_id_fkey"
            columns: ["cart_id"]
            isOneToOne: false
            referencedRelation: "carts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cart_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      carts: {
        Row: {
          created_at: string
          id: string
          partner_id: string | null
          session_token: string | null
          status: string
          tenant_id: string
          total: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          partner_id?: string | null
          session_token?: string | null
          status?: string
          tenant_id: string
          total?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          partner_id?: string | null
          session_token?: string | null
          status?: string
          tenant_id?: string
          total?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "carts_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "carts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_items: {
        Row: {
          category: string | null
          created_at: string
          created_by: string | null
          default_price: number
          default_tax_rate: number
          description: string | null
          id: string
          is_active: boolean
          name: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          created_by?: string | null
          default_price?: number
          default_tax_rate?: number
          description?: string | null
          id?: string
          is_active?: boolean
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          category?: string | null
          created_at?: string
          created_by?: string | null
          default_price?: number
          default_tax_rate?: number
          description?: string | null
          id?: string
          is_active?: boolean
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "catalog_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      channel_members: {
        Row: {
          channel_id: string
          id: string
          joined_at: string
          role: string
          tenant_id: string
          user_id: string
        }
        Insert: {
          channel_id: string
          id?: string
          joined_at?: string
          role?: string
          tenant_id: string
          user_id: string
        }
        Update: {
          channel_id?: string
          id?: string
          joined_at?: string
          role?: string
          tenant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "channel_members_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "channel_members_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      channel_messages: {
        Row: {
          author_id: string | null
          body: string
          channel_id: string
          created_at: string
          id: string
          tenant_id: string
        }
        Insert: {
          author_id?: string | null
          body: string
          channel_id: string
          created_at?: string
          id?: string
          tenant_id: string
        }
        Update: {
          author_id?: string | null
          body?: string
          channel_id?: string
          created_at?: string
          id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "channel_messages_channel_id_fkey"
            columns: ["channel_id"]
            isOneToOne: false
            referencedRelation: "channels"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "channel_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      channels: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_private: boolean
          name: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_private?: boolean
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_private?: boolean
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "channels_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_messages: {
        Row: {
          body: string
          created_at: string
          id: string
          sender_type: string
          session_id: string
          tenant_id: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          sender_type?: string
          session_id: string
          tenant_id: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          sender_type?: string
          session_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_messages_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "chat_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_sessions: {
        Row: {
          assigned_to: string | null
          created_at: string
          ended_at: string | null
          family_user_id: string | null
          id: string
          started_at: string
          status: string
          tenant_id: string
          visitor_email: string | null
          visitor_name: string | null
        }
        Insert: {
          assigned_to?: string | null
          created_at?: string
          ended_at?: string | null
          family_user_id?: string | null
          id?: string
          started_at?: string
          status?: string
          tenant_id: string
          visitor_email?: string | null
          visitor_name?: string | null
        }
        Update: {
          assigned_to?: string | null
          created_at?: string
          ended_at?: string | null
          family_user_id?: string | null
          id?: string
          started_at?: string
          status?: string
          tenant_id?: string
          visitor_email?: string | null
          visitor_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "chat_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_acecqa_assessments: {
        Row: {
          area_ratings: Json
          assessed_at: string
          centre_id: string
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          overall_rating: string
          report_attachment_id: string | null
          tenant_id: string
        }
        Insert: {
          area_ratings: Json
          assessed_at: string
          centre_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          overall_rating: string
          report_attachment_id?: string | null
          tenant_id: string
        }
        Update: {
          area_ratings?: Json
          assessed_at?: string
          centre_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          overall_rating?: string
          report_attachment_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_acecqa_assessments_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_acecqa_assessments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_attendance: {
        Row: {
          attendance_date: string
          centre_id: string
          created_at: string
          enrolment_id: string
          id: string
          is_absent: boolean
          is_late: boolean
          kiosk_device_id: string | null
          notes: string | null
          room_id: string | null
          sign_in_at: string | null
          sign_in_by_name: string | null
          sign_in_signature: string | null
          sign_out_at: string | null
          sign_out_by_name: string | null
          sign_out_signature: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          attendance_date?: string
          centre_id: string
          created_at?: string
          enrolment_id: string
          id?: string
          is_absent?: boolean
          is_late?: boolean
          kiosk_device_id?: string | null
          notes?: string | null
          room_id?: string | null
          sign_in_at?: string | null
          sign_in_by_name?: string | null
          sign_in_signature?: string | null
          sign_out_at?: string | null
          sign_out_by_name?: string | null
          sign_out_signature?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          attendance_date?: string
          centre_id?: string
          created_at?: string
          enrolment_id?: string
          id?: string
          is_absent?: boolean
          is_late?: boolean
          kiosk_device_id?: string | null
          notes?: string | null
          room_id?: string | null
          sign_in_at?: string | null
          sign_in_by_name?: string | null
          sign_in_signature?: string | null
          sign_out_at?: string | null
          sign_out_by_name?: string | null
          sign_out_signature?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_attendance_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_attendance_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: false
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_attendance_kiosk_device_id_fkey"
            columns: ["kiosk_device_id"]
            isOneToOne: false
            referencedRelation: "childcare_kiosk_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_attendance_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "childcare_rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_bookings: {
        Row: {
          booking_date: string
          centre_id: string
          created_at: string
          end_time: string | null
          enrolment_id: string
          fee_amount: number | null
          fee_cents: number | null
          id: string
          is_recurring: boolean
          notes: string | null
          room_id: string | null
          session_type: string
          start_time: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          booking_date: string
          centre_id: string
          created_at?: string
          end_time?: string | null
          enrolment_id: string
          fee_amount?: number | null
          fee_cents?: number | null
          id?: string
          is_recurring?: boolean
          notes?: string | null
          room_id?: string | null
          session_type?: string
          start_time?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          booking_date?: string
          centre_id?: string
          created_at?: string
          end_time?: string | null
          enrolment_id?: string
          fee_amount?: number | null
          fee_cents?: number | null
          id?: string
          is_recurring?: boolean
          notes?: string | null
          room_id?: string | null
          session_type?: string
          start_time?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_bookings_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_bookings_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: false
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_bookings_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "childcare_rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_ccs_activity_bands: {
        Row: {
          band_code: string
          hours_lower: number
          hours_upper: number | null
          id: string
          subsidised_hours_per_fortnight: number
        }
        Insert: {
          band_code: string
          hours_lower?: number
          hours_upper?: number | null
          id?: string
          subsidised_hours_per_fortnight?: number
        }
        Update: {
          band_code?: string
          hours_lower?: number
          hours_upper?: number | null
          id?: string
          subsidised_hours_per_fortnight?: number
        }
        Relationships: []
      }
      childcare_ccs_claim_queue: {
        Row: {
          absence_code: string | null
          attendance_id: string | null
          booking_id: string
          ccs_error_code: string | null
          ccs_error_message: string | null
          ccs_percent: number
          ccs_response: Json | null
          ccs_subsidy_cents: number
          centre_id: string
          created_at: string
          enrolment_id: string
          hourly_fee_cents: number
          hours_attended: number
          id: string
          parent_gap_cents: number
          retry_count: number
          status: string
          submitted_at: string | null
          tenant_id: string
          updated_at: string
          week_start: string
        }
        Insert: {
          absence_code?: string | null
          attendance_id?: string | null
          booking_id: string
          ccs_error_code?: string | null
          ccs_error_message?: string | null
          ccs_percent?: number
          ccs_response?: Json | null
          ccs_subsidy_cents?: number
          centre_id: string
          created_at?: string
          enrolment_id: string
          hourly_fee_cents?: number
          hours_attended?: number
          id?: string
          parent_gap_cents?: number
          retry_count?: number
          status?: string
          submitted_at?: string | null
          tenant_id: string
          updated_at?: string
          week_start: string
        }
        Update: {
          absence_code?: string | null
          attendance_id?: string | null
          booking_id?: string
          ccs_error_code?: string | null
          ccs_error_message?: string | null
          ccs_percent?: number
          ccs_response?: Json | null
          ccs_subsidy_cents?: number
          centre_id?: string
          created_at?: string
          enrolment_id?: string
          hourly_fee_cents?: number
          hours_attended?: number
          id?: string
          parent_gap_cents?: number
          retry_count?: number
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          updated_at?: string
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_ccs_claim_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_ccs_rate_table: {
        Row: {
          ccs_percent: number
          effective_from: string
          hourly_cap_cents: number
          id: string
          income_lower_cents: number
          income_upper_cents: number | null
          notes: string | null
          service_type: string
        }
        Insert: {
          ccs_percent?: number
          effective_from: string
          hourly_cap_cents?: number
          id?: string
          income_lower_cents?: number
          income_upper_cents?: number | null
          notes?: string | null
          service_type: string
        }
        Update: {
          ccs_percent?: number
          effective_from?: string
          hourly_cap_cents?: number
          id?: string
          income_lower_cents?: number
          income_upper_cents?: number | null
          notes?: string | null
          service_type?: string
        }
        Relationships: []
      }
      childcare_centres: {
        Row: {
          address: string | null
          close_time: string | null
          code: string | null
          created_at: string
          deleted_at: string | null
          email: string | null
          id: string
          licensed_capacity: number
          metadata: Json
          name: string
          open_time: string | null
          phone: string | null
          postcode: string | null
          state: string | null
          status: string
          suburb: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          address?: string | null
          close_time?: string | null
          code?: string | null
          created_at?: string
          deleted_at?: string | null
          email?: string | null
          id?: string
          licensed_capacity?: number
          metadata?: Json
          name: string
          open_time?: string | null
          phone?: string | null
          postcode?: string | null
          state?: string | null
          status?: string
          suburb?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          address?: string | null
          close_time?: string | null
          code?: string | null
          created_at?: string
          deleted_at?: string | null
          email?: string | null
          id?: string
          licensed_capacity?: number
          metadata?: Json
          name?: string
          open_time?: string | null
          phone?: string | null
          postcode?: string | null
          state?: string | null
          status?: string
          suburb?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      childcare_child_health_records: {
        Row: {
          allergies: Json
          anaphylaxis_action_plan_attachment_id: string | null
          anaphylaxis_action_plan_expiry: string | null
          asthma_action_plan_attachment_id: string | null
          asthma_action_plan_expiry: string | null
          created_at: string
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          emergency_contact_relationship: string | null
          enrolment_id: string
          gp_name: string | null
          gp_phone: string | null
          id: string
          immunisation_history_statement_attachment_id: string | null
          immunisation_last_verified: string | null
          immunisation_next_due: string | null
          immunisation_status: string | null
          medical_conditions: Json
          medicare_number: string | null
          notes: string | null
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          allergies?: Json
          anaphylaxis_action_plan_attachment_id?: string | null
          anaphylaxis_action_plan_expiry?: string | null
          asthma_action_plan_attachment_id?: string | null
          asthma_action_plan_expiry?: string | null
          created_at?: string
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relationship?: string | null
          enrolment_id: string
          gp_name?: string | null
          gp_phone?: string | null
          id?: string
          immunisation_history_statement_attachment_id?: string | null
          immunisation_last_verified?: string | null
          immunisation_next_due?: string | null
          immunisation_status?: string | null
          medical_conditions?: Json
          medicare_number?: string | null
          notes?: string | null
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          allergies?: Json
          anaphylaxis_action_plan_attachment_id?: string | null
          anaphylaxis_action_plan_expiry?: string | null
          asthma_action_plan_attachment_id?: string | null
          asthma_action_plan_expiry?: string | null
          created_at?: string
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relationship?: string | null
          enrolment_id?: string
          gp_name?: string | null
          gp_phone?: string | null
          id?: string
          immunisation_history_statement_attachment_id?: string | null
          immunisation_last_verified?: string | null
          immunisation_next_due?: string | null
          immunisation_status?: string | null
          medical_conditions?: Json
          medicare_number?: string | null
          notes?: string | null
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "childcare_child_health_records_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: true
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_child_health_records_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_daily_reports: {
        Row: {
          activities: Json
          attendance_id: string | null
          created_at: string
          educator_notes: string | null
          enrolment_id: string
          id: string
          meals: Json
          mood: string | null
          nappies: Json
          parent_viewed_at: string | null
          photo_urls: string
          published_at: string | null
          published_by: string | null
          report_date: string
          sleeps: Json
          status: string
          tenant_id: string
          toileting: Json
          updated_at: string
        }
        Insert: {
          activities?: Json
          attendance_id?: string | null
          created_at?: string
          educator_notes?: string | null
          enrolment_id: string
          id?: string
          meals?: Json
          mood?: string | null
          nappies?: Json
          parent_viewed_at?: string | null
          photo_urls?: string
          published_at?: string | null
          published_by?: string | null
          report_date: string
          sleeps?: Json
          status?: string
          tenant_id: string
          toileting?: Json
          updated_at?: string
        }
        Update: {
          activities?: Json
          attendance_id?: string | null
          created_at?: string
          educator_notes?: string | null
          enrolment_id?: string
          id?: string
          meals?: Json
          mood?: string | null
          nappies?: Json
          parent_viewed_at?: string | null
          photo_urls?: string
          published_at?: string | null
          published_by?: string | null
          report_date?: string
          sleeps?: Json
          status?: string
          tenant_id?: string
          toileting?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_daily_reports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_educator_qualifications: {
        Row: {
          created_at: string
          deleted_at: string | null
          employee_id: string
          evidence_attachment_id: string | null
          expiry_date: string
          id: string
          issued_date: string | null
          qualification_number: string | null
          qualification_type: string
          state: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          deleted_at?: string | null
          employee_id: string
          evidence_attachment_id?: string | null
          expiry_date: string
          id?: string
          issued_date?: string | null
          qualification_number?: string | null
          qualification_type: string
          state?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          employee_id?: string
          evidence_attachment_id?: string | null
          expiry_date?: string
          id?: string
          issued_date?: string | null
          qualification_number?: string | null
          qualification_type?: string
          state?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_educator_qualifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_enrolments: {
        Row: {
          ccs_eligible: boolean
          ccs_percentage: number | null
          centre_id: string
          child_crn: string | null
          child_date_of_birth: string
          child_first_name: string
          child_last_name: string
          created_at: string
          days_of_week: number[]
          deleted_at: string | null
          end_date: string | null
          guardian_id: string | null
          id: string
          metadata: Json
          notes: string | null
          parent_crn: string | null
          parent_email: string | null
          parent_name: string
          parent_phone: string | null
          room_id: string | null
          start_date: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          ccs_eligible?: boolean
          ccs_percentage?: number | null
          centre_id: string
          child_crn?: string | null
          child_date_of_birth: string
          child_first_name: string
          child_last_name: string
          created_at?: string
          days_of_week?: number[]
          deleted_at?: string | null
          end_date?: string | null
          guardian_id?: string | null
          id?: string
          metadata?: Json
          notes?: string | null
          parent_crn?: string | null
          parent_email?: string | null
          parent_name: string
          parent_phone?: string | null
          room_id?: string | null
          start_date?: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          ccs_eligible?: boolean
          ccs_percentage?: number | null
          centre_id?: string
          child_crn?: string | null
          child_date_of_birth?: string
          child_first_name?: string
          child_last_name?: string
          created_at?: string
          days_of_week?: number[]
          deleted_at?: string | null
          end_date?: string | null
          guardian_id?: string | null
          id?: string
          metadata?: Json
          notes?: string | null
          parent_crn?: string | null
          parent_email?: string | null
          parent_name?: string
          parent_phone?: string | null
          room_id?: string | null
          start_date?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_enrolments_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_enrolments_guardian_id_fkey"
            columns: ["guardian_id"]
            isOneToOne: false
            referencedRelation: "childcare_guardians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_enrolments_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "childcare_rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_family_ccs_profiles: {
        Row: {
          activity_hours_per_fortnight: number
          activity_test_band: string
          created_at: string
          cwa_reference: string | null
          cwa_signed_at: string | null
          deleted_at: string | null
          enrolment_id: string
          family_income_cents: number
          guardian_id: string | null
          id: string
          income_year: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          activity_hours_per_fortnight?: number
          activity_test_band?: string
          created_at?: string
          cwa_reference?: string | null
          cwa_signed_at?: string | null
          deleted_at?: string | null
          enrolment_id: string
          family_income_cents?: number
          guardian_id?: string | null
          id?: string
          income_year: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          activity_hours_per_fortnight?: number
          activity_test_band?: string
          created_at?: string
          cwa_reference?: string | null
          cwa_signed_at?: string | null
          deleted_at?: string | null
          enrolment_id?: string
          family_income_cents?: number
          guardian_id?: string | null
          id?: string
          income_year?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_family_ccs_profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_guardians: {
        Row: {
          client_id: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          email: string | null
          full_name: string
          id: string
          notes: string | null
          phone: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          full_name: string
          id?: string
          notes?: string | null
          phone?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          full_name?: string
          id?: string
          notes?: string | null
          phone?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_guardians_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_kiosk_devices: {
        Row: {
          centre_id: string
          created_at: string
          device_code: string
          device_name: string
          id: string
          last_seen_at: string | null
          paired: boolean
          paired_at: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          centre_id: string
          created_at?: string
          device_code: string
          device_name: string
          id?: string
          last_seen_at?: string | null
          paired?: boolean
          paired_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          centre_id?: string
          created_at?: string
          device_code?: string
          device_name?: string
          id?: string
          last_seen_at?: string | null
          paired?: boolean
          paired_at?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_kiosk_devices_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_nqf_quality_areas: {
        Row: {
          area_name: string
          area_number: number
          centre_id: string
          created_at: string
          current_rating: string | null
          id: string
          last_assessed_at: string | null
          next_review_due: string | null
          notes: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          area_name: string
          area_number: number
          centre_id: string
          created_at?: string
          current_rating?: string | null
          id?: string
          last_assessed_at?: string | null
          next_review_due?: string | null
          notes?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          area_name?: string
          area_number?: number
          centre_id?: string
          created_at?: string
          current_rating?: string | null
          id?: string
          last_assessed_at?: string | null
          next_review_due?: string | null
          notes?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_nqf_quality_areas_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_nqf_quality_areas_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_parent_dd_authorisations: {
        Row: {
          account_holder_name: string
          account_last4: string | null
          authorised_at: string
          authorised_ip: string
          authorised_user_agent: string | null
          basiq_account_id: string | null
          basiq_user_id: string | null
          bsb: string | null
          created_at: string
          enrolment_id: string | null
          guardian_id: string | null
          id: string
          revoked_at: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          account_holder_name: string
          account_last4?: string | null
          authorised_at?: string
          authorised_ip?: string
          authorised_user_agent?: string | null
          basiq_account_id?: string | null
          basiq_user_id?: string | null
          bsb?: string | null
          created_at?: string
          enrolment_id?: string | null
          guardian_id?: string | null
          id?: string
          revoked_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          account_holder_name?: string
          account_last4?: string | null
          authorised_at?: string
          authorised_ip?: string
          authorised_user_agent?: string | null
          basiq_account_id?: string | null
          basiq_user_id?: string | null
          bsb?: string | null
          created_at?: string
          enrolment_id?: string | null
          guardian_id?: string | null
          id?: string
          revoked_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_parent_dd_authorisations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_qip_actions: {
        Row: {
          area_number: number
          centre_id: string
          completed_at: string | null
          completed_by: string | null
          created_at: string
          deleted_at: string | null
          description: string | null
          due_date: string | null
          evidence_attachment_ids: string[]
          id: string
          owner_employee_id: string | null
          priority: string
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          area_number: number
          centre_id: string
          completed_at?: string | null
          completed_by?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          due_date?: string | null
          evidence_attachment_ids?: string[]
          id?: string
          owner_employee_id?: string | null
          priority?: string
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          area_number?: number
          centre_id?: string
          completed_at?: string | null
          completed_by?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          due_date?: string | null
          evidence_attachment_ids?: string[]
          id?: string
          owner_employee_id?: string | null
          priority?: string
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_qip_actions_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_qip_actions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_rooms: {
        Row: {
          age_max_months: number
          age_min_months: number
          centre_id: string
          created_at: string
          deleted_at: string | null
          educator_ratio: number
          id: string
          licensed_capacity: number
          name: string
          room_type: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          age_max_months?: number
          age_min_months?: number
          centre_id: string
          created_at?: string
          deleted_at?: string | null
          educator_ratio?: number
          id?: string
          licensed_capacity?: number
          name: string
          room_type?: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          age_max_months?: number
          age_min_months?: number
          centre_id?: string
          created_at?: string
          deleted_at?: string | null
          educator_ratio?: number
          id?: string
          licensed_capacity?: number
          name?: string
          room_type?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_rooms_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
        ]
      }
      childcare_rostering_overrides: {
        Row: {
          blocked_reasons: Json
          created_at: string
          employee_id: string
          id: string
          overridden_by: string
          override_justification: string
          shift_end: string
          shift_start: string
          tenant_id: string
        }
        Insert: {
          blocked_reasons: Json
          created_at?: string
          employee_id: string
          id?: string
          overridden_by: string
          override_justification: string
          shift_end: string
          shift_start: string
          tenant_id: string
        }
        Update: {
          blocked_reasons?: Json
          created_at?: string
          employee_id?: string
          id?: string
          overridden_by?: string
          override_justification?: string
          shift_end?: string
          shift_start?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "childcare_rostering_overrides_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      claim_gate_config: {
        Row: {
          claim_window_days: number
          created_at: string
          price_cap_mode: string
          remittance_days_after_funder_payment: number
          require_attendance: boolean
          require_funder_payment_before_remittance: boolean
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          claim_window_days?: number
          created_at?: string
          price_cap_mode?: string
          remittance_days_after_funder_payment?: number
          require_attendance?: boolean
          require_funder_payment_before_remittance?: boolean
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          claim_window_days?: number
          created_at?: string
          price_cap_mode?: string
          remittance_days_after_funder_payment?: number
          require_attendance?: boolean
          require_funder_payment_before_remittance?: boolean
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "claim_gate_config_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      classification_configs: {
        Row: {
          claim_route: string
          claim_window_days: number | null
          created_at: string
          enforce_price_cap: boolean
          invoice_prefix: string
          is_active: boolean
          key: string
          label: string
          management_type: string | null
          mandatory_fields: Json
          price_source: string | null
          program: string
          regulator: string | null
          source: string | null
          updated_at: string
          verified_at: string | null
          worker_screening: Json
        }
        Insert: {
          claim_route: string
          claim_window_days?: number | null
          created_at?: string
          enforce_price_cap?: boolean
          invoice_prefix: string
          is_active?: boolean
          key: string
          label: string
          management_type?: string | null
          mandatory_fields?: Json
          price_source?: string | null
          program: string
          regulator?: string | null
          source?: string | null
          updated_at?: string
          verified_at?: string | null
          worker_screening?: Json
        }
        Update: {
          claim_route?: string
          claim_window_days?: number | null
          created_at?: string
          enforce_price_cap?: boolean
          invoice_prefix?: string
          is_active?: boolean
          key?: string
          label?: string
          management_type?: string | null
          mandatory_fields?: Json
          price_source?: string | null
          program?: string
          regulator?: string | null
          source?: string | null
          updated_at?: string
          verified_at?: string | null
          worker_screening?: Json
        }
        Relationships: []
      }
      client_allergies: {
        Row: {
          allergen: string
          client_id: string
          created_at: string
          ended_at: string | null
          id: string
          notes: string | null
          reaction: string | null
          recorded_by: string | null
          severity: string
          source: string
          source_document_id: string | null
          tenant_id: string
          updated_at: string
          verified_at: string | null
          verified_by: string | null
        }
        Insert: {
          allergen: string
          client_id: string
          created_at?: string
          ended_at?: string | null
          id?: string
          notes?: string | null
          reaction?: string | null
          recorded_by?: string | null
          severity?: string
          source?: string
          source_document_id?: string | null
          tenant_id: string
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
        }
        Update: {
          allergen?: string
          client_id?: string
          created_at?: string
          ended_at?: string | null
          id?: string
          notes?: string | null
          reaction?: string | null
          recorded_by?: string | null
          severity?: string
          source?: string
          source_document_id?: string | null
          tenant_id?: string
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "client_allergies_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_allergies_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_assignments: {
        Row: {
          assigned_by: string | null
          client_id: string
          created_at: string
          employee_id: string
          id: string
          is_active: boolean
          role: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assigned_by?: string | null
          client_id: string
          created_at?: string
          employee_id: string
          id?: string
          is_active?: boolean
          role?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assigned_by?: string | null
          client_id?: string
          created_at?: string
          employee_id?: string
          id?: string
          is_active?: boolean
          role?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_assignments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_assignments_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_assignments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_attendance: {
        Row: {
          break_duration_minutes: number | null
          break_end: string | null
          break_start: string | null
          check_in: string
          check_in_lat: number | null
          check_in_lng: number | null
          check_out: string | null
          check_out_lat: number | null
          check_out_lng: number | null
          client_id: string
          client_signature_url: string | null
          created_at: string
          employee_id: string
          geofence_lat: number | null
          geofence_lng: number | null
          geofence_radius: number | null
          id: string
          is_demo_data: boolean
          is_locked: boolean
          is_within_geofence: boolean | null
          locked_at: string | null
          notes: string | null
          shift_id: string | null
          tenant_id: string
          worked_hours: number | null
        }
        Insert: {
          break_duration_minutes?: number | null
          break_end?: string | null
          break_start?: string | null
          check_in?: string
          check_in_lat?: number | null
          check_in_lng?: number | null
          check_out?: string | null
          check_out_lat?: number | null
          check_out_lng?: number | null
          client_id: string
          client_signature_url?: string | null
          created_at?: string
          employee_id: string
          geofence_lat?: number | null
          geofence_lng?: number | null
          geofence_radius?: number | null
          id?: string
          is_demo_data?: boolean
          is_locked?: boolean
          is_within_geofence?: boolean | null
          locked_at?: string | null
          notes?: string | null
          shift_id?: string | null
          tenant_id: string
          worked_hours?: number | null
        }
        Update: {
          break_duration_minutes?: number | null
          break_end?: string | null
          break_start?: string | null
          check_in?: string
          check_in_lat?: number | null
          check_in_lng?: number | null
          check_out?: string | null
          check_out_lat?: number | null
          check_out_lng?: number | null
          client_id?: string
          client_signature_url?: string | null
          created_at?: string
          employee_id?: string
          geofence_lat?: number | null
          geofence_lng?: number | null
          geofence_radius?: number | null
          id?: string
          is_demo_data?: boolean
          is_locked?: boolean
          is_within_geofence?: boolean | null
          locked_at?: string | null
          notes?: string | null
          shift_id?: string | null
          tenant_id?: string
          worked_hours?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "client_attendance_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_attendance_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_attendance_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_attendance_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_clinical_conflicts: {
        Row: {
          client_id: string
          created_at: string
          detected_at: string
          field_path: string
          held_source: string | null
          held_value: string | null
          id: string
          proposed_document_id: string | null
          proposed_source: string | null
          proposed_value: string | null
          resolution: string | null
          resolved_at: string | null
          resolved_by: string | null
          tenant_id: string
        }
        Insert: {
          client_id: string
          created_at?: string
          detected_at?: string
          field_path: string
          held_source?: string | null
          held_value?: string | null
          id?: string
          proposed_document_id?: string | null
          proposed_source?: string | null
          proposed_value?: string | null
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          tenant_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          detected_at?: string
          field_path?: string
          held_source?: string | null
          held_value?: string | null
          id?: string
          proposed_document_id?: string | null
          proposed_source?: string | null
          proposed_value?: string | null
          resolution?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_clinical_conflicts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_clinical_conflicts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_clinical_profile: {
        Row: {
          advance_care_directive: boolean
          advance_care_directive_ref: string | null
          client_id: string
          communication_needs: string | null
          created_at: string
          dietary_requirements: string | null
          epoa_contact_id: string | null
          epoa_status: string | null
          gp_name: string | null
          gp_phone: string | null
          gp_practice: string | null
          mobility_needs: string | null
          preferred_hospital: string | null
          source: string
          source_document_id: string | null
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          advance_care_directive?: boolean
          advance_care_directive_ref?: string | null
          client_id: string
          communication_needs?: string | null
          created_at?: string
          dietary_requirements?: string | null
          epoa_contact_id?: string | null
          epoa_status?: string | null
          gp_name?: string | null
          gp_phone?: string | null
          gp_practice?: string | null
          mobility_needs?: string | null
          preferred_hospital?: string | null
          source?: string
          source_document_id?: string | null
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          advance_care_directive?: boolean
          advance_care_directive_ref?: string | null
          client_id?: string
          communication_needs?: string | null
          created_at?: string
          dietary_requirements?: string | null
          epoa_contact_id?: string | null
          epoa_status?: string | null
          gp_name?: string | null
          gp_phone?: string | null
          gp_practice?: string | null
          mobility_needs?: string | null
          preferred_hospital?: string | null
          source?: string
          source_document_id?: string | null
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "client_clinical_profile_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_clinical_profile_epoa_contact_id_fkey"
            columns: ["epoa_contact_id"]
            isOneToOne: false
            referencedRelation: "client_contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_clinical_profile_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_conditions: {
        Row: {
          client_id: string
          condition: string
          created_at: string
          diagnosed_on: string | null
          id: string
          is_primary: boolean
          management_notes: string | null
          recorded_by: string | null
          resolved_at: string | null
          source: string
          source_document_id: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          condition: string
          created_at?: string
          diagnosed_on?: string | null
          id?: string
          is_primary?: boolean
          management_notes?: string | null
          recorded_by?: string | null
          resolved_at?: string | null
          source?: string
          source_document_id?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          condition?: string
          created_at?: string
          diagnosed_on?: string | null
          id?: string
          is_primary?: boolean
          management_notes?: string | null
          recorded_by?: string | null
          resolved_at?: string | null
          source?: string
          source_document_id?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_conditions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_conditions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_consents: {
        Row: {
          client_id: string
          consent_text_version: string | null
          consent_type: string
          created_at: string
          evidence_ref: string | null
          expires_at: string | null
          granted_at: string
          granted_by: string
          id: string
          ip: unknown
          is_demo_data: boolean
          notes: string | null
          purpose: string | null
          revocation_reason: string | null
          revoked_at: string | null
          revoked_by: string | null
          scope: string[]
          share_with_entity_id: string | null
          share_with_kind: string | null
          share_with_name: string | null
          source: string
          supersedes: string | null
          tenant_id: string
        }
        Insert: {
          client_id: string
          consent_text_version?: string | null
          consent_type: string
          created_at?: string
          evidence_ref?: string | null
          expires_at?: string | null
          granted_at?: string
          granted_by: string
          id?: string
          ip?: unknown
          is_demo_data?: boolean
          notes?: string | null
          purpose?: string | null
          revocation_reason?: string | null
          revoked_at?: string | null
          revoked_by?: string | null
          scope?: string[]
          share_with_entity_id?: string | null
          share_with_kind?: string | null
          share_with_name?: string | null
          source?: string
          supersedes?: string | null
          tenant_id: string
        }
        Update: {
          client_id?: string
          consent_text_version?: string | null
          consent_type?: string
          created_at?: string
          evidence_ref?: string | null
          expires_at?: string | null
          granted_at?: string
          granted_by?: string
          id?: string
          ip?: unknown
          is_demo_data?: boolean
          notes?: string | null
          purpose?: string | null
          revocation_reason?: string | null
          revoked_at?: string | null
          revoked_by?: string | null
          scope?: string[]
          share_with_entity_id?: string | null
          share_with_kind?: string | null
          share_with_name?: string | null
          source?: string
          supersedes?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_consents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_supersedes_fk"
            columns: ["supersedes"]
            isOneToOne: false
            referencedRelation: "client_consents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_consents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_contacts: {
        Row: {
          authority_evidence_ref: string | null
          client_id: string
          created_at: string
          email: string | null
          id: string
          is_demo_data: boolean
          is_emergency: boolean
          is_primary: boolean
          name: string
          nominee_type: Database["public"]["Enums"]["nominee_type"] | null
          notes: string | null
          phone: string | null
          relationship: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          authority_evidence_ref?: string | null
          client_id: string
          created_at?: string
          email?: string | null
          id?: string
          is_demo_data?: boolean
          is_emergency?: boolean
          is_primary?: boolean
          name: string
          nominee_type?: Database["public"]["Enums"]["nominee_type"] | null
          notes?: string | null
          phone?: string | null
          relationship?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          authority_evidence_ref?: string | null
          client_id?: string
          created_at?: string
          email?: string | null
          id?: string
          is_demo_data?: boolean
          is_emergency?: boolean
          is_primary?: boolean
          name?: string
          nominee_type?: Database["public"]["Enums"]["nominee_type"] | null
          notes?: string | null
          phone?: string | null
          relationship?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_contacts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_contacts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_documents: {
        Row: {
          client_id: string
          created_at: string
          document_type: string
          file_name: string
          file_path: string
          file_size: number | null
          id: string
          is_demo_data: boolean
          mime_type: string | null
          notes: string | null
          requested_by: string | null
          status: string
          tenant_id: string
          updated_at: string
          uploaded_by: string | null
        }
        Insert: {
          client_id: string
          created_at?: string
          document_type?: string
          file_name: string
          file_path: string
          file_size?: number | null
          id?: string
          is_demo_data?: boolean
          mime_type?: string | null
          notes?: string | null
          requested_by?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          uploaded_by?: string | null
        }
        Update: {
          client_id?: string
          created_at?: string
          document_type?: string
          file_name?: string
          file_path?: string
          file_size?: number | null
          id?: string
          is_demo_data?: boolean
          mime_type?: string | null
          notes?: string | null
          requested_by?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "client_documents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_documents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_intake_progress: {
        Row: {
          client_id: string
          completed_at: string | null
          completed_by: string | null
          created_at: string
          data: Json | null
          id: string
          is_demo_data: boolean
          status: string
          step: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          completed_at?: string | null
          completed_by?: string | null
          created_at?: string
          data?: Json | null
          id?: string
          is_demo_data?: boolean
          status?: string
          step: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          completed_at?: string | null
          completed_by?: string | null
          created_at?: string
          data?: Json | null
          id?: string
          is_demo_data?: boolean
          status?: string
          step?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_intake_progress_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_notes: {
        Row: {
          ai_quality_feedback: string | null
          ai_quality_score: number | null
          author_id: string | null
          client_id: string
          content: string
          created_at: string
          delivered_by_entity_id: string | null
          id: string
          is_demo_data: boolean
          is_task: boolean
          note_type: string
          quality_reviewed_at: string | null
          quality_reviewed_by: string | null
          quality_verdict: string | null
          related_goal_id: string | null
          shift_id: string | null
          task_completed: boolean
          task_completed_at: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          ai_quality_feedback?: string | null
          ai_quality_score?: number | null
          author_id?: string | null
          client_id: string
          content: string
          created_at?: string
          delivered_by_entity_id?: string | null
          id?: string
          is_demo_data?: boolean
          is_task?: boolean
          note_type?: string
          quality_reviewed_at?: string | null
          quality_reviewed_by?: string | null
          quality_verdict?: string | null
          related_goal_id?: string | null
          shift_id?: string | null
          task_completed?: boolean
          task_completed_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          ai_quality_feedback?: string | null
          ai_quality_score?: number | null
          author_id?: string | null
          client_id?: string
          content?: string
          created_at?: string
          delivered_by_entity_id?: string | null
          id?: string
          is_demo_data?: boolean
          is_task?: boolean
          note_type?: string
          quality_reviewed_at?: string | null
          quality_reviewed_by?: string | null
          quality_verdict?: string | null
          related_goal_id?: string | null
          shift_id?: string | null
          task_completed?: boolean
          task_completed_at?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_notes_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_notes_related_goal_id_fkey"
            columns: ["related_goal_id"]
            isOneToOne: false
            referencedRelation: "care_plan_goals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_notes_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      client_shifts: {
        Row: {
          allowances_json: Json | null
          approved_by: string | null
          authorization_status: string
          block_reason: string | null
          care_plan_id: string | null
          checklist_id: string | null
          client_id: string
          completed_at: string | null
          completion_blocked: boolean | null
          compliance_status: string
          coordinator_authorized_at: string | null
          coordinator_authorized_by: string | null
          created_at: string
          created_by: string | null
          day_type: string | null
          delivered_by_entity_id: string | null
          employee_id: string | null
          end_time: string
          id: string
          is_broken_shift: boolean
          is_demo_data: boolean
          is_locked: boolean | null
          is_recurring: boolean | null
          is_sleepover: boolean
          location_id: string | null
          locked_at: string | null
          mileage_km: number | null
          mileage_verified: boolean | null
          ndis_support_item_number: string | null
          notes: string | null
          pre_shift_completed_at: string | null
          provider_authorized_at: string | null
          provider_authorized_by: string | null
          recurrence_pattern: string | null
          regulatory_override: boolean
          schads_level: number | null
          segment: string
          service_type: string | null
          shift_date: string
          shift_pay_locked: boolean
          shift_pay_locked_at: string | null
          sla_breach: boolean | null
          sla_notes_submitted_at: string | null
          start_time: string
          status: string
          subcontractor_liability: boolean
          sync_status: string | null
          tenant_id: string
          title: string | null
          unit_price: number | null
          updated_at: string
        }
        Insert: {
          allowances_json?: Json | null
          approved_by?: string | null
          authorization_status?: string
          block_reason?: string | null
          care_plan_id?: string | null
          checklist_id?: string | null
          client_id: string
          completed_at?: string | null
          completion_blocked?: boolean | null
          compliance_status?: string
          coordinator_authorized_at?: string | null
          coordinator_authorized_by?: string | null
          created_at?: string
          created_by?: string | null
          day_type?: string | null
          delivered_by_entity_id?: string | null
          employee_id?: string | null
          end_time: string
          id?: string
          is_broken_shift?: boolean
          is_demo_data?: boolean
          is_locked?: boolean | null
          is_recurring?: boolean | null
          is_sleepover?: boolean
          location_id?: string | null
          locked_at?: string | null
          mileage_km?: number | null
          mileage_verified?: boolean | null
          ndis_support_item_number?: string | null
          notes?: string | null
          pre_shift_completed_at?: string | null
          provider_authorized_at?: string | null
          provider_authorized_by?: string | null
          recurrence_pattern?: string | null
          regulatory_override?: boolean
          schads_level?: number | null
          segment?: string
          service_type?: string | null
          shift_date: string
          shift_pay_locked?: boolean
          shift_pay_locked_at?: string | null
          sla_breach?: boolean | null
          sla_notes_submitted_at?: string | null
          start_time: string
          status?: string
          subcontractor_liability?: boolean
          sync_status?: string | null
          tenant_id: string
          title?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          allowances_json?: Json | null
          approved_by?: string | null
          authorization_status?: string
          block_reason?: string | null
          care_plan_id?: string | null
          checklist_id?: string | null
          client_id?: string
          completed_at?: string | null
          completion_blocked?: boolean | null
          compliance_status?: string
          coordinator_authorized_at?: string | null
          coordinator_authorized_by?: string | null
          created_at?: string
          created_by?: string | null
          day_type?: string | null
          delivered_by_entity_id?: string | null
          employee_id?: string | null
          end_time?: string
          id?: string
          is_broken_shift?: boolean
          is_demo_data?: boolean
          is_locked?: boolean | null
          is_recurring?: boolean | null
          is_sleepover?: boolean
          location_id?: string | null
          locked_at?: string | null
          mileage_km?: number | null
          mileage_verified?: boolean | null
          ndis_support_item_number?: string | null
          notes?: string | null
          pre_shift_completed_at?: string | null
          provider_authorized_at?: string | null
          provider_authorized_by?: string | null
          recurrence_pattern?: string | null
          regulatory_override?: boolean
          schads_level?: number | null
          segment?: string
          service_type?: string | null
          shift_date?: string
          shift_pay_locked?: boolean
          shift_pay_locked_at?: string | null
          sla_breach?: boolean | null
          sla_notes_submitted_at?: string | null
          start_time?: string
          status?: string
          subcontractor_liability?: boolean
          sync_status?: string | null
          tenant_id?: string
          title?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_shifts_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_shifts_checklist_id_fkey"
            columns: ["checklist_id"]
            isOneToOne: false
            referencedRelation: "compliance_checklists"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_shifts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_shifts_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "client_shifts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      clients: {
        Row: {
          address: string | null
          aged_care_number: string | null
          aged_care_number_enc: string | null
          aged_care_number_mask: string | null
          atsi_status: string | null
          city: string | null
          company: string | null
          country: string | null
          country_of_birth: string | null
          created_at: string
          created_by: string | null
          cultural_considerations: string | null
          date_of_birth: string | null
          deleted_at: string | null
          email: string | null
          external_id: string | null
          firewall_mode: Database["public"]["Enums"]["firewall_mode"]
          firewall_mode_set_at: string | null
          firewall_mode_set_by: string | null
          gender: string | null
          geofence_radius_meters: number | null
          id: string
          is_complex: boolean
          is_demo_data: boolean
          latitude: number | null
          location_id: string | null
          longitude: number | null
          means_test_class: string | null
          metadata: Json | null
          name: string
          ndis_number: string | null
          ndis_number_enc: string | null
          ndis_number_mask: string | null
          notes: string | null
          phone: string | null
          plan_management_type: Database["public"]["Enums"]["plan_management_type"]
          plan_manager_email: string | null
          plan_manager_name: string | null
          plan_manager_phone: string | null
          preferred_name: string | null
          primary_disability: string | null
          primary_language: string | null
          requires_interpreter: boolean
          segment: string
          source_participant_id: string | null
          state: string | null
          status: string
          support_coordination_level: number | null
          support_coordinator_email: string | null
          support_coordinator_name: string | null
          support_coordinator_phone: string | null
          support_level: string | null
          tenant_id: string
          updated_at: string
          user_id: string | null
          zip_code: string | null
        }
        Insert: {
          address?: string | null
          aged_care_number?: string | null
          aged_care_number_enc?: string | null
          aged_care_number_mask?: string | null
          atsi_status?: string | null
          city?: string | null
          company?: string | null
          country?: string | null
          country_of_birth?: string | null
          created_at?: string
          created_by?: string | null
          cultural_considerations?: string | null
          date_of_birth?: string | null
          deleted_at?: string | null
          email?: string | null
          external_id?: string | null
          firewall_mode?: Database["public"]["Enums"]["firewall_mode"]
          firewall_mode_set_at?: string | null
          firewall_mode_set_by?: string | null
          gender?: string | null
          geofence_radius_meters?: number | null
          id?: string
          is_complex?: boolean
          is_demo_data?: boolean
          latitude?: number | null
          location_id?: string | null
          longitude?: number | null
          means_test_class?: string | null
          metadata?: Json | null
          name: string
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          notes?: string | null
          phone?: string | null
          plan_management_type?: Database["public"]["Enums"]["plan_management_type"]
          plan_manager_email?: string | null
          plan_manager_name?: string | null
          plan_manager_phone?: string | null
          preferred_name?: string | null
          primary_disability?: string | null
          primary_language?: string | null
          requires_interpreter?: boolean
          segment?: string
          source_participant_id?: string | null
          state?: string | null
          status?: string
          support_coordination_level?: number | null
          support_coordinator_email?: string | null
          support_coordinator_name?: string | null
          support_coordinator_phone?: string | null
          support_level?: string | null
          tenant_id: string
          updated_at?: string
          user_id?: string | null
          zip_code?: string | null
        }
        Update: {
          address?: string | null
          aged_care_number?: string | null
          aged_care_number_enc?: string | null
          aged_care_number_mask?: string | null
          atsi_status?: string | null
          city?: string | null
          company?: string | null
          country?: string | null
          country_of_birth?: string | null
          created_at?: string
          created_by?: string | null
          cultural_considerations?: string | null
          date_of_birth?: string | null
          deleted_at?: string | null
          email?: string | null
          external_id?: string | null
          firewall_mode?: Database["public"]["Enums"]["firewall_mode"]
          firewall_mode_set_at?: string | null
          firewall_mode_set_by?: string | null
          gender?: string | null
          geofence_radius_meters?: number | null
          id?: string
          is_complex?: boolean
          is_demo_data?: boolean
          latitude?: number | null
          location_id?: string | null
          longitude?: number | null
          means_test_class?: string | null
          metadata?: Json | null
          name?: string
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          notes?: string | null
          phone?: string | null
          plan_management_type?: Database["public"]["Enums"]["plan_management_type"]
          plan_manager_email?: string | null
          plan_manager_name?: string | null
          plan_manager_phone?: string | null
          preferred_name?: string | null
          primary_disability?: string | null
          primary_language?: string | null
          requires_interpreter?: boolean
          segment?: string
          source_participant_id?: string | null
          state?: string | null
          status?: string
          support_coordination_level?: number | null
          support_coordinator_email?: string | null
          support_coordinator_name?: string | null
          support_coordinator_phone?: string | null
          support_level?: string | null
          tenant_id?: string
          updated_at?: string
          user_id?: string | null
          zip_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clients_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      clinical_appointments: {
        Row: {
          appointment_end: string
          appointment_start: string
          booking_url: string | null
          client_id: string
          clinic_address: string | null
          clinic_name: string
          confirmation_source: string | null
          confirmed_at: string | null
          created_at: string
          created_by: string | null
          discipline: string | null
          escort_requested: boolean
          escort_shift_id: string | null
          funded: boolean
          funding_item: string | null
          handed_off_at: string | null
          id: string
          notes: string | null
          practitioner: string | null
          privately_funded: boolean
          return_travel_minutes: number
          state: string
          tenant_id: string
          tier: string
          travel_lead_minutes: number
          updated_at: string
        }
        Insert: {
          appointment_end: string
          appointment_start: string
          booking_url?: string | null
          client_id: string
          clinic_address?: string | null
          clinic_name: string
          confirmation_source?: string | null
          confirmed_at?: string | null
          created_at?: string
          created_by?: string | null
          discipline?: string | null
          escort_requested?: boolean
          escort_shift_id?: string | null
          funded?: boolean
          funding_item?: string | null
          handed_off_at?: string | null
          id?: string
          notes?: string | null
          practitioner?: string | null
          privately_funded?: boolean
          return_travel_minutes?: number
          state?: string
          tenant_id: string
          tier?: string
          travel_lead_minutes?: number
          updated_at?: string
        }
        Update: {
          appointment_end?: string
          appointment_start?: string
          booking_url?: string | null
          client_id?: string
          clinic_address?: string | null
          clinic_name?: string
          confirmation_source?: string | null
          confirmed_at?: string | null
          created_at?: string
          created_by?: string | null
          discipline?: string | null
          escort_requested?: boolean
          escort_shift_id?: string | null
          funded?: boolean
          funding_item?: string | null
          handed_off_at?: string | null
          id?: string
          notes?: string | null
          practitioner?: string | null
          privately_funded?: boolean
          return_travel_minutes?: number
          state?: string
          tenant_id?: string
          tier?: string
          travel_lead_minutes?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "clinical_appointments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_appointments_escort_shift_id_fkey"
            columns: ["escort_shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "clinical_appointments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      communications: {
        Row: {
          body_preview: string | null
          channel: string
          created_at: string
          created_by: string | null
          direction: string
          entity_id: string | null
          entity_type: string | null
          from_address: string | null
          id: string
          message_id: string | null
          metadata: Json | null
          read_at: string | null
          sent_at: string | null
          status: string
          subject: string | null
          template_name: string | null
          tenant_id: string
          to_address: string
          triggered_by: string
          triggered_by_id: string | null
          updated_at: string
        }
        Insert: {
          body_preview?: string | null
          channel?: string
          created_at?: string
          created_by?: string | null
          direction?: string
          entity_id?: string | null
          entity_type?: string | null
          from_address?: string | null
          id?: string
          message_id?: string | null
          metadata?: Json | null
          read_at?: string | null
          sent_at?: string | null
          status?: string
          subject?: string | null
          template_name?: string | null
          tenant_id: string
          to_address: string
          triggered_by?: string
          triggered_by_id?: string | null
          updated_at?: string
        }
        Update: {
          body_preview?: string | null
          channel?: string
          created_at?: string
          created_by?: string | null
          direction?: string
          entity_id?: string | null
          entity_type?: string | null
          from_address?: string | null
          id?: string
          message_id?: string | null
          metadata?: Json | null
          read_at?: string | null
          sent_at?: string | null
          status?: string
          subject?: string | null
          template_name?: string | null
          tenant_id?: string
          to_address?: string
          triggered_by?: string
          triggered_by_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "communications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_access_attempts: {
        Row: {
          action: string
          attempted_at: string
          email: string | null
          id: string
          ip_address: string
          success: boolean
        }
        Insert: {
          action: string
          attempted_at?: string
          email?: string | null
          id?: string
          ip_address: string
          success?: boolean
        }
        Update: {
          action?: string
          attempted_at?: string
          email?: string | null
          id?: string
          ip_address?: string
          success?: boolean
        }
        Relationships: []
      }
      compliance_business_profiles: {
        Row: {
          abn: string | null
          acn: string | null
          address_line1: string | null
          address_line2: string | null
          business_name: string | null
          contact_person: string | null
          contact_role: string | null
          created_at: string
          email: string
          email_contact: string | null
          id: string
          logo_path: string | null
          ndis_provider_no: string | null
          phone: string | null
          postcode: string | null
          prefill_enabled: boolean
          state: string | null
          suburb: string | null
          trading_name: string | null
          updated_at: string
          website: string | null
        }
        Insert: {
          abn?: string | null
          acn?: string | null
          address_line1?: string | null
          address_line2?: string | null
          business_name?: string | null
          contact_person?: string | null
          contact_role?: string | null
          created_at?: string
          email: string
          email_contact?: string | null
          id?: string
          logo_path?: string | null
          ndis_provider_no?: string | null
          phone?: string | null
          postcode?: string | null
          prefill_enabled?: boolean
          state?: string | null
          suburb?: string | null
          trading_name?: string | null
          updated_at?: string
          website?: string | null
        }
        Update: {
          abn?: string | null
          acn?: string | null
          address_line1?: string | null
          address_line2?: string | null
          business_name?: string | null
          contact_person?: string | null
          contact_role?: string | null
          created_at?: string
          email?: string
          email_contact?: string | null
          id?: string
          logo_path?: string | null
          ndis_provider_no?: string | null
          phone?: string | null
          postcode?: string | null
          prefill_enabled?: boolean
          state?: string | null
          suburb?: string | null
          trading_name?: string | null
          updated_at?: string
          website?: string | null
        }
        Relationships: []
      }
      compliance_checklist_items: {
        Row: {
          checklist_id: string
          condition_trigger: string | null
          created_at: string
          description: string | null
          id: string
          is_mandatory: boolean | null
          item_type: string
          label: string
          options: Json | null
          requires_notes: boolean | null
          requires_photo: boolean | null
          sort_order: number | null
          tenant_id: string
        }
        Insert: {
          checklist_id: string
          condition_trigger?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_mandatory?: boolean | null
          item_type?: string
          label: string
          options?: Json | null
          requires_notes?: boolean | null
          requires_photo?: boolean | null
          sort_order?: number | null
          tenant_id: string
        }
        Update: {
          checklist_id?: string
          condition_trigger?: string | null
          created_at?: string
          description?: string | null
          id?: string
          is_mandatory?: boolean | null
          item_type?: string
          label?: string
          options?: Json | null
          requires_notes?: boolean | null
          requires_photo?: boolean | null
          sort_order?: number | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "compliance_checklist_items_checklist_id_fkey"
            columns: ["checklist_id"]
            isOneToOne: false
            referencedRelation: "compliance_checklists"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "compliance_checklist_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_checklists: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_active: boolean | null
          is_default: boolean | null
          name: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          is_default?: boolean | null
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean | null
          is_default?: boolean | null
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "compliance_checklists_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_doc_entitlements: {
        Row: {
          access_token: string
          amount_paid: number
          created_at: string
          currency: string
          document_id: string | null
          email: string
          environment: string
          id: string
          invoice_email: string | null
          paddle_customer_id: string | null
          paddle_transaction_id: string | null
          payment_provider: string
          prefill: boolean
          scope: string
          status: string
          tenant_id: string | null
          user_id: string | null
        }
        Insert: {
          access_token?: string
          amount_paid?: number
          created_at?: string
          currency?: string
          document_id?: string | null
          email: string
          environment?: string
          id?: string
          invoice_email?: string | null
          paddle_customer_id?: string | null
          paddle_transaction_id?: string | null
          payment_provider?: string
          prefill?: boolean
          scope: string
          status?: string
          tenant_id?: string | null
          user_id?: string | null
        }
        Update: {
          access_token?: string
          amount_paid?: number
          created_at?: string
          currency?: string
          document_id?: string | null
          email?: string
          environment?: string
          id?: string
          invoice_email?: string | null
          paddle_customer_id?: string | null
          paddle_transaction_id?: string | null
          payment_provider?: string
          prefill?: boolean
          scope?: string
          status?: string
          tenant_id?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "compliance_doc_entitlements_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "compliance_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "compliance_doc_entitlements_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_doc_purchases: {
        Row: {
          amount_paid: number
          document_id: string
          id: string
          payment_reference: string | null
          payment_status: string
          purchased_at: string
          purchased_by: string | null
          tenant_id: string
        }
        Insert: {
          amount_paid?: number
          document_id: string
          id?: string
          payment_reference?: string | null
          payment_status?: string
          purchased_at?: string
          purchased_by?: string | null
          tenant_id: string
        }
        Update: {
          amount_paid?: number
          document_id?: string
          id?: string
          payment_reference?: string | null
          payment_status?: string
          purchased_at?: string
          purchased_by?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "compliance_doc_purchases_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "compliance_documents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "compliance_doc_purchases_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_documents: {
        Row: {
          category: string
          created_at: string
          description: string | null
          file_path: string | null
          id: string
          is_active: boolean
          module: string
          preview_text: string | null
          price_aud: number
          sort_order: number
          title: string
          updated_at: string
        }
        Insert: {
          category?: string
          created_at?: string
          description?: string | null
          file_path?: string | null
          id?: string
          is_active?: boolean
          module?: string
          preview_text?: string | null
          price_aud?: number
          sort_order?: number
          title: string
          updated_at?: string
        }
        Update: {
          category?: string
          created_at?: string
          description?: string | null
          file_path?: string | null
          id?: string
          is_active?: boolean
          module?: string
          preview_text?: string | null
          price_aud?: number
          sort_order?: number
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      compliance_email_otps: {
        Row: {
          code_hash: string
          consumed_at: string | null
          created_at: string
          email: string
          expires_at: string
          failed_attempts: number
          id: string
          ip_address: string | null
          locked_until: string | null
        }
        Insert: {
          code_hash: string
          consumed_at?: string | null
          created_at?: string
          email: string
          expires_at: string
          failed_attempts?: number
          id?: string
          ip_address?: string | null
          locked_until?: string | null
        }
        Update: {
          code_hash?: string
          consumed_at?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          failed_attempts?: number
          id?: string
          ip_address?: string | null
          locked_until?: string | null
        }
        Relationships: []
      }
      compliance_escalations: {
        Row: {
          compliance_record_id: string | null
          created_at: string
          employee_id: string
          escalation_type: string
          id: string
          notified_users: Json | null
          reason: string
          resolution_notes: string | null
          resolved_at: string | null
          resolved_by: string | null
          severity: string
          shift_id: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          compliance_record_id?: string | null
          created_at?: string
          employee_id: string
          escalation_type?: string
          id?: string
          notified_users?: Json | null
          reason: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          shift_id: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          compliance_record_id?: string | null
          created_at?: string
          employee_id?: string
          escalation_type?: string
          id?: string
          notified_users?: Json | null
          reason?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          shift_id?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "compliance_escalations_compliance_record_id_fkey"
            columns: ["compliance_record_id"]
            isOneToOne: false
            referencedRelation: "shift_compliance_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "compliance_escalations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "compliance_escalations_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "compliance_escalations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_overrides: {
        Row: {
          created_at: string
          id: string
          overridden_by: string
          override_type: string
          override_used: boolean | null
          reason: string
          shift_id: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          overridden_by: string
          override_type: string
          override_used?: boolean | null
          reason: string
          shift_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          overridden_by?: string
          override_type?: string
          override_used?: boolean | null
          reason?: string
          shift_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "compliance_overrides_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      compliance_sessions: {
        Row: {
          created_at: string
          email: string
          expires_at: string
          id: string
          ip_address: string | null
          is_active: boolean
          last_used_at: string | null
          revoked_at: string | null
          token_hash: string
        }
        Insert: {
          created_at?: string
          email: string
          expires_at: string
          id?: string
          ip_address?: string | null
          is_active?: boolean
          last_used_at?: string | null
          revoked_at?: string | null
          token_hash: string
        }
        Update: {
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          ip_address?: string | null
          is_active?: boolean
          last_used_at?: string | null
          revoked_at?: string | null
          token_hash?: string
        }
        Relationships: []
      }
      conflict_disclosures: {
        Row: {
          acknowledged_at: string | null
          acknowledged_via: string | null
          context_ref: string | null
          created_by: string | null
          disclosure_text: string
          disclosure_type: string
          id: string
          participant_id: string
          provider_id: string | null
          shown_at: string
          tenant_id: string
          witnessed_by: string | null
        }
        Insert: {
          acknowledged_at?: string | null
          acknowledged_via?: string | null
          context_ref?: string | null
          created_by?: string | null
          disclosure_text: string
          disclosure_type: string
          id?: string
          participant_id: string
          provider_id?: string | null
          shown_at?: string
          tenant_id: string
          witnessed_by?: string | null
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_via?: string | null
          context_ref?: string | null
          created_by?: string | null
          disclosure_text?: string
          disclosure_type?: string
          id?: string
          participant_id?: string
          provider_id?: string | null
          shown_at?: string
          tenant_id?: string
          witnessed_by?: string | null
        }
        Relationships: []
      }
      contractor_compliance_faults: {
        Row: {
          created_at: string
          detail: string | null
          detected_at: string
          employee_id: string | null
          fault_type: string
          id: string
          provider_id: string
          resolved_at: string | null
          resolved_by: string | null
          shift_id: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          detail?: string | null
          detected_at?: string
          employee_id?: string | null
          fault_type: string
          id?: string
          provider_id: string
          resolved_at?: string | null
          resolved_by?: string | null
          shift_id?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          detail?: string | null
          detected_at?: string
          employee_id?: string | null
          fault_type?: string
          id?: string
          provider_id?: string
          resolved_at?: string | null
          resolved_by?: string | null
          shift_id?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      coordinator_assignments: {
        Row: {
          client_id: string
          created_at: string
          id: string
          is_active: boolean
          program_type: string
          tenant_id: string
          user_id: string
        }
        Insert: {
          client_id: string
          created_at?: string
          id?: string
          is_active?: boolean
          program_type?: string
          tenant_id: string
          user_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          id?: string
          is_active?: boolean
          program_type?: string
          tenant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coordinator_assignments_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coordinator_assignments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      coordinator_billing_entries: {
        Row: {
          client_id: string
          created_at: string
          description: string | null
          duration_minutes: number
          id: string
          idempotency_key: string | null
          invoice_id: string | null
          segment: string
          session_id: string | null
          status: string
          support_item_number: string | null
          tenant_id: string
          total_amount: number | null
          unit_price: number | null
          updated_at: string
          user_id: string
        }
        Insert: {
          client_id: string
          created_at?: string
          description?: string | null
          duration_minutes: number
          id?: string
          idempotency_key?: string | null
          invoice_id?: string | null
          segment?: string
          session_id?: string | null
          status?: string
          support_item_number?: string | null
          tenant_id: string
          total_amount?: number | null
          unit_price?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          description?: string | null
          duration_minutes?: number
          id?: string
          idempotency_key?: string | null
          invoice_id?: string | null
          segment?: string
          session_id?: string | null
          status?: string
          support_item_number?: string | null
          tenant_id?: string
          total_amount?: number | null
          unit_price?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coordinator_billing_entries_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coordinator_billing_entries_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coordinator_billing_entries_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "coordinator_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coordinator_billing_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      coordinator_sessions: {
        Row: {
          active_duration_seconds: number | null
          activity_type: string
          billing_processed: boolean | null
          client_id: string
          created_at: string
          ended_at: string | null
          id: string
          idempotency_key: string | null
          idle_duration_seconds: number | null
          is_billable: boolean | null
          started_at: string
          tenant_id: string
          user_id: string
        }
        Insert: {
          active_duration_seconds?: number | null
          activity_type?: string
          billing_processed?: boolean | null
          client_id: string
          created_at?: string
          ended_at?: string | null
          id?: string
          idempotency_key?: string | null
          idle_duration_seconds?: number | null
          is_billable?: boolean | null
          started_at?: string
          tenant_id: string
          user_id: string
        }
        Update: {
          active_duration_seconds?: number | null
          activity_type?: string
          billing_processed?: boolean | null
          client_id?: string
          created_at?: string
          ended_at?: string | null
          id?: string
          idempotency_key?: string | null
          idle_duration_seconds?: number | null
          is_billable?: boolean | null
          started_at?: string
          tenant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "coordinator_sessions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "coordinator_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      courses: {
        Row: {
          category: string | null
          created_at: string
          deleted_at: string | null
          description: string | null
          duration_hours: number | null
          enrollment_count: number | null
          id: string
          instructor_id: string | null
          is_mandatory: boolean
          is_published: boolean
          pass_mark: number | null
          price: number | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          category?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          duration_hours?: number | null
          enrollment_count?: number | null
          id?: string
          instructor_id?: string | null
          is_mandatory?: boolean
          is_published?: boolean
          pass_mark?: number | null
          price?: number | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          category?: string | null
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          duration_hours?: number | null
          enrollment_count?: number | null
          id?: string
          instructor_id?: string | null
          is_mandatory?: boolean
          is_published?: boolean
          pass_mark?: number | null
          price?: number | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "courses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_activities: {
        Row: {
          created_at: string
          created_by: string | null
          deal_id: string
          id: string
          note: string | null
          tenant_id: string
          type: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deal_id: string
          id?: string
          note?: string | null
          tenant_id: string
          type: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deal_id?: string
          id?: string
          note?: string | null
          tenant_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "crm_activities_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "crm_deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crm_activities_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_contacts: {
        Row: {
          company: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          email: string | null
          id: string
          is_demo_data: boolean
          lead_score: number | null
          lead_source: string | null
          lead_status: Database["public"]["Enums"]["lead_status"] | null
          name: string
          phone: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          company?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_demo_data?: boolean
          lead_score?: number | null
          lead_source?: string | null
          lead_status?: Database["public"]["Enums"]["lead_status"] | null
          name: string
          phone?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          company?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_demo_data?: boolean
          lead_score?: number | null
          lead_source?: string | null
          lead_status?: Database["public"]["Enums"]["lead_status"] | null
          name?: string
          phone?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "crm_contacts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      crm_deals: {
        Row: {
          assigned_to: string | null
          contact_id: string | null
          created_at: string
          deleted_at: string | null
          id: string
          is_demo_data: boolean
          partner_id: string | null
          probability: number
          stage: Database["public"]["Enums"]["deal_stage"]
          tenant_id: string
          title: string
          updated_at: string
          value: number
        }
        Insert: {
          assigned_to?: string | null
          contact_id?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          is_demo_data?: boolean
          partner_id?: string | null
          probability?: number
          stage?: Database["public"]["Enums"]["deal_stage"]
          tenant_id: string
          title: string
          updated_at?: string
          value?: number
        }
        Update: {
          assigned_to?: string | null
          contact_id?: string | null
          created_at?: string
          deleted_at?: string | null
          id?: string
          is_demo_data?: boolean
          partner_id?: string | null
          probability?: number
          stage?: Database["public"]["Enums"]["deal_stage"]
          tenant_id?: string
          title?: string
          updated_at?: string
          value?: number
        }
        Relationships: [
          {
            foreignKeyName: "crm_deals_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "crm_contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crm_deals_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "crm_deals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      currencies: {
        Row: {
          code: string
          exchange_rate: number
          id: string
          is_active: boolean
          name: string
          symbol: string
          updated_at: string
        }
        Insert: {
          code: string
          exchange_rate?: number
          id?: string
          is_active?: boolean
          name: string
          symbol?: string
          updated_at?: string
        }
        Update: {
          code?: string
          exchange_rate?: number
          id?: string
          is_active?: boolean
          name?: string
          symbol?: string
          updated_at?: string
        }
        Relationships: []
      }
      data_breach_assessments: {
        Row: {
          assessed_by: string | null
          assessment_completed_at: string | null
          assessment_due_at: string | null
          assessment_reasons: string | null
          contained_at: string | null
          containment_actions: string | null
          created_at: string
          description: string
          discovered_at: string
          discovered_by: string | null
          id: string
          individuals_affected: number | null
          individuals_identified: boolean
          individuals_notification_method: string | null
          individuals_notified_at: string | null
          information_types: string[]
          is_eligible_data_breach: boolean | null
          oaic_notified_at: string | null
          oaic_reference: string | null
          reference: string | null
          serious_harm_factors: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assessed_by?: string | null
          assessment_completed_at?: string | null
          assessment_due_at?: string | null
          assessment_reasons?: string | null
          contained_at?: string | null
          containment_actions?: string | null
          created_at?: string
          description: string
          discovered_at?: string
          discovered_by?: string | null
          id?: string
          individuals_affected?: number | null
          individuals_identified?: boolean
          individuals_notification_method?: string | null
          individuals_notified_at?: string | null
          information_types?: string[]
          is_eligible_data_breach?: boolean | null
          oaic_notified_at?: string | null
          oaic_reference?: string | null
          reference?: string | null
          serious_harm_factors?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assessed_by?: string | null
          assessment_completed_at?: string | null
          assessment_due_at?: string | null
          assessment_reasons?: string | null
          contained_at?: string | null
          containment_actions?: string | null
          created_at?: string
          description?: string
          discovered_at?: string
          discovered_by?: string | null
          id?: string
          individuals_affected?: number | null
          individuals_identified?: boolean
          individuals_notification_method?: string | null
          individuals_notified_at?: string | null
          information_types?: string[]
          is_eligible_data_breach?: boolean | null
          oaic_notified_at?: string | null
          oaic_reference?: string | null
          reference?: string | null
          serious_harm_factors?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "data_breach_assessments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      dead_letter_events: {
        Row: {
          created_at: string
          error: string
          event_name: string | null
          event_payload: Json
          id: string
          last_attempt_at: string | null
          max_retries: number
          next_retry_at: string | null
          resolved_at: string | null
          retry_count: number
          source_agent_id: string | null
          status: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          error: string
          event_name?: string | null
          event_payload?: Json
          id?: string
          last_attempt_at?: string | null
          max_retries?: number
          next_retry_at?: string | null
          resolved_at?: string | null
          retry_count?: number
          source_agent_id?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          error?: string
          event_name?: string | null
          event_payload?: Json
          id?: string
          last_attempt_at?: string | null
          max_retries?: number
          next_retry_at?: string | null
          resolved_at?: string | null
          retry_count?: number
          source_agent_id?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "dead_letter_events_source_agent_id_fkey"
            columns: ["source_agent_id"]
            isOneToOne: false
            referencedRelation: "agents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "dead_letter_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      demo_requests: {
        Row: {
          company: string | null
          created_at: string
          email: string
          id: string
          message: string | null
          name: string
          phone: string | null
        }
        Insert: {
          company?: string | null
          created_at?: string
          email: string
          id?: string
          message?: string | null
          name: string
          phone?: string | null
        }
        Update: {
          company?: string | null
          created_at?: string
          email?: string
          id?: string
          message?: string | null
          name?: string
          phone?: string | null
        }
        Relationships: []
      }
      departments: {
        Row: {
          created_at: string
          id: string
          manager_id: string | null
          name: string
          parent_id: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          manager_id?: string | null
          name: string
          parent_id?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          manager_id?: string | null
          name?: string
          parent_id?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "departments_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "departments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      dex_report_events: {
        Row: {
          created_at: string
          created_by: string | null
          detail: Json | null
          event_type: string | null
          from_status: string | null
          id: string
          report_id: string | null
          tenant_id: string
          to_status: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string | null
          from_status?: string | null
          id?: string
          report_id?: string | null
          tenant_id: string
          to_status?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string | null
          from_status?: string | null
          id?: string
          report_id?: string | null
          tenant_id?: string
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "dex_report_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      dex_reports: {
        Row: {
          case_count: number
          client_count: number
          created_at: string
          data: Json
          id: string
          period_end: string
          period_label: string
          period_start: string
          session_count: number
          session_hours: number
          status: string
          submitted_at: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          case_count?: number
          client_count?: number
          created_at?: string
          data?: Json
          id?: string
          period_end: string
          period_label: string
          period_start: string
          session_count?: number
          session_hours?: number
          status?: string
          submitted_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          case_count?: number
          client_count?: number
          created_at?: string
          data?: Json
          id?: string
          period_end?: string
          period_label?: string
          period_start?: string
          session_count?: number
          session_hours?: number
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "dex_reports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      direct_messages: {
        Row: {
          body: string
          created_at: string
          id: string
          is_read: boolean
          read_at: string | null
          recipient_id: string
          sender_id: string
          tenant_id: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          is_read?: boolean
          read_at?: string | null
          recipient_id: string
          sender_id: string
          tenant_id: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          is_read?: boolean
          read_at?: string | null
          recipient_id?: string
          sender_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "direct_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      document_compliance: {
        Row: {
          blocks_shifts: boolean | null
          created_at: string
          document_name: string
          document_type: string
          employee_id: string
          expiry_date: string | null
          file_path: string | null
          id: string
          issued_date: string | null
          reminder_sent_at: string | null
          status: string
          tenant_id: string
          updated_at: string
          verified_at: string | null
          verified_by: string | null
        }
        Insert: {
          blocks_shifts?: boolean | null
          created_at?: string
          document_name: string
          document_type: string
          employee_id: string
          expiry_date?: string | null
          file_path?: string | null
          id?: string
          issued_date?: string | null
          reminder_sent_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
        }
        Update: {
          blocks_shifts?: boolean | null
          created_at?: string
          document_name?: string
          document_type?: string
          employee_id?: string
          expiry_date?: string | null
          file_path?: string | null
          id?: string
          issued_date?: string | null
          reminder_sent_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          verified_at?: string | null
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "document_compliance_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_compliance_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      document_folders: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          name: string
          parent_id: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          parent_id?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          parent_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_folders_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "document_folders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "document_folders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      dr_drills: {
        Row: {
          checksum_ok: boolean
          created_at: string
          drill_at: string
          evidence: string
          id: string
          kind: string
          performed_by: string | null
        }
        Insert: {
          checksum_ok: boolean
          created_at?: string
          drill_at?: string
          evidence: string
          id?: string
          kind?: string
          performed_by?: string | null
        }
        Update: {
          checksum_ok?: boolean
          created_at?: string
          drill_at?: string
          evidence?: string
          id?: string
          kind?: string
          performed_by?: string | null
        }
        Relationships: []
      }
      email_campaigns: {
        Row: {
          body_html: string | null
          click_count: number | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          name: string
          open_count: number | null
          scheduled_at: string | null
          sent_at: string | null
          sent_count: number | null
          status: string
          subject: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          body_html?: string | null
          click_count?: number | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          name: string
          open_count?: number | null
          scheduled_at?: string | null
          sent_at?: string | null
          sent_count?: number | null
          status?: string
          subject?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          body_html?: string | null
          click_count?: number | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          name?: string
          open_count?: number | null
          scheduled_at?: string | null
          sent_at?: string | null
          sent_count?: number | null
          status?: string
          subject?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_campaigns_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      email_logs: {
        Row: {
          campaign_id: string | null
          created_at: string
          error_message: string | null
          id: string
          idempotency_key: string | null
          sent_at: string | null
          status: string
          subject: string | null
          tenant_id: string
          to_email: string
        }
        Insert: {
          campaign_id?: string | null
          created_at?: string
          error_message?: string | null
          id?: string
          idempotency_key?: string | null
          sent_at?: string | null
          status?: string
          subject?: string | null
          tenant_id: string
          to_email: string
        }
        Update: {
          campaign_id?: string | null
          created_at?: string
          error_message?: string | null
          id?: string
          idempotency_key?: string | null
          sent_at?: string | null
          status?: string
          subject?: string | null
          tenant_id?: string
          to_email?: string
        }
        Relationships: [
          {
            foreignKeyName: "email_logs_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "email_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "email_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      email_send_log: {
        Row: {
          created_at: string
          error_message: string | null
          id: string
          message_id: string | null
          metadata: Json | null
          recipient_email: string
          status: string
          template_name: string
        }
        Insert: {
          created_at?: string
          error_message?: string | null
          id?: string
          message_id?: string | null
          metadata?: Json | null
          recipient_email: string
          status: string
          template_name: string
        }
        Update: {
          created_at?: string
          error_message?: string | null
          id?: string
          message_id?: string | null
          metadata?: Json | null
          recipient_email?: string
          status?: string
          template_name?: string
        }
        Relationships: []
      }
      email_send_state: {
        Row: {
          auth_email_ttl_minutes: number
          batch_size: number
          id: number
          retry_after_until: string | null
          send_delay_ms: number
          transactional_email_ttl_minutes: number
          updated_at: string
        }
        Insert: {
          auth_email_ttl_minutes?: number
          batch_size?: number
          id?: number
          retry_after_until?: string | null
          send_delay_ms?: number
          transactional_email_ttl_minutes?: number
          updated_at?: string
        }
        Update: {
          auth_email_ttl_minutes?: number
          batch_size?: number
          id?: number
          retry_after_until?: string | null
          send_delay_ms?: number
          transactional_email_ttl_minutes?: number
          updated_at?: string
        }
        Relationships: []
      }
      email_unsubscribe_tokens: {
        Row: {
          created_at: string
          email: string
          id: string
          token: string
          used_at: string | null
        }
        Insert: {
          created_at?: string
          email: string
          id?: string
          token: string
          used_at?: string | null
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          token?: string
          used_at?: string | null
        }
        Relationships: []
      }
      emar_records: {
        Row: {
          administered_at: string | null
          administered_by: string | null
          allergy_override_ack: boolean
          allergy_override_detail: string | null
          client_id: string
          created_at: string | null
          employee_id: string | null
          id: string
          medication_id: string
          notes: string | null
          refusal_reason: string | null
          scheduled_time: string | null
          shift_id: string | null
          status: string
          tenant_id: string
          witness_employee_id: string | null
        }
        Insert: {
          administered_at?: string | null
          administered_by?: string | null
          allergy_override_ack?: boolean
          allergy_override_detail?: string | null
          client_id: string
          created_at?: string | null
          employee_id?: string | null
          id?: string
          medication_id: string
          notes?: string | null
          refusal_reason?: string | null
          scheduled_time?: string | null
          shift_id?: string | null
          status?: string
          tenant_id: string
          witness_employee_id?: string | null
        }
        Update: {
          administered_at?: string | null
          administered_by?: string | null
          allergy_override_ack?: boolean
          allergy_override_detail?: string | null
          client_id?: string
          created_at?: string | null
          employee_id?: string | null
          id?: string
          medication_id?: string
          notes?: string | null
          refusal_reason?: string | null
          scheduled_time?: string | null
          shift_id?: string | null
          status?: string
          tenant_id?: string
          witness_employee_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "emar_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "emar_records_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "emar_records_medication_id_fkey"
            columns: ["medication_id"]
            isOneToOne: false
            referencedRelation: "medications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "emar_records_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "emar_records_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "emar_records_witness_employee_id_fkey"
            columns: ["witness_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      employee_qualifications: {
        Row: {
          created_at: string
          created_by: string | null
          deleted_at: string | null
          document_url: string | null
          employee_id: string
          expiry_date: string
          id: string
          issue_date: string | null
          issuing_state: string | null
          notes: string | null
          qualification_number: string | null
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          document_url?: string | null
          employee_id: string
          expiry_date: string
          id?: string
          issue_date?: string | null
          issuing_state?: string | null
          notes?: string | null
          qualification_number?: string | null
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          document_url?: string | null
          employee_id?: string
          expiry_date?: string
          id?: string
          issue_date?: string | null
          issuing_state?: string | null
          notes?: string | null
          qualification_number?: string | null
          qualification_type?: Database["public"]["Enums"]["qualification_type_enum"]
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "employee_qualifications_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employee_qualifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      employees: {
        Row: {
          address: string | null
          bank_account_name: string | null
          bank_account_number: string | null
          bank_account_number_enc: string | null
          bank_account_number_mask: string | null
          bank_bsb: string | null
          compliance_grace_until: string | null
          created_at: string
          deleted_at: string | null
          department: string | null
          department_id: string | null
          email: string | null
          emergency_contact_name: string | null
          emergency_contact_phone: string | null
          emergency_contact_relationship: string | null
          external_id: string | null
          full_name: string
          hire_date: string
          id: string
          is_active: boolean
          is_demo_data: boolean
          is_registered_nurse: boolean
          location_id: string | null
          onboarding_approved_at: string | null
          onboarding_approved_by: string | null
          onboarding_rejection_reason: string | null
          onboarding_status: Database["public"]["Enums"]["onboarding_status"]
          onboarding_submitted_at: string | null
          phone: string | null
          position: string | null
          provider_id: string | null
          salary: number | null
          schads_employment_type: string | null
          schads_level: number | null
          schads_pay_point: number | null
          super_fund_name: string | null
          super_member_number: string | null
          super_member_number_enc: string | null
          super_member_number_mask: string | null
          super_usi: string | null
          super_usi_enc: string | null
          super_usi_mask: string | null
          tenant_id: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          address?: string | null
          bank_account_name?: string | null
          bank_account_number?: string | null
          bank_account_number_enc?: string | null
          bank_account_number_mask?: string | null
          bank_bsb?: string | null
          compliance_grace_until?: string | null
          created_at?: string
          deleted_at?: string | null
          department?: string | null
          department_id?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relationship?: string | null
          external_id?: string | null
          full_name: string
          hire_date?: string
          id?: string
          is_active?: boolean
          is_demo_data?: boolean
          is_registered_nurse?: boolean
          location_id?: string | null
          onboarding_approved_at?: string | null
          onboarding_approved_by?: string | null
          onboarding_rejection_reason?: string | null
          onboarding_status?: Database["public"]["Enums"]["onboarding_status"]
          onboarding_submitted_at?: string | null
          phone?: string | null
          position?: string | null
          provider_id?: string | null
          salary?: number | null
          schads_employment_type?: string | null
          schads_level?: number | null
          schads_pay_point?: number | null
          super_fund_name?: string | null
          super_member_number?: string | null
          super_member_number_enc?: string | null
          super_member_number_mask?: string | null
          super_usi?: string | null
          super_usi_enc?: string | null
          super_usi_mask?: string | null
          tenant_id: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          address?: string | null
          bank_account_name?: string | null
          bank_account_number?: string | null
          bank_account_number_enc?: string | null
          bank_account_number_mask?: string | null
          bank_bsb?: string | null
          compliance_grace_until?: string | null
          created_at?: string
          deleted_at?: string | null
          department?: string | null
          department_id?: string | null
          email?: string | null
          emergency_contact_name?: string | null
          emergency_contact_phone?: string | null
          emergency_contact_relationship?: string | null
          external_id?: string | null
          full_name?: string
          hire_date?: string
          id?: string
          is_active?: boolean
          is_demo_data?: boolean
          is_registered_nurse?: boolean
          location_id?: string | null
          onboarding_approved_at?: string | null
          onboarding_approved_by?: string | null
          onboarding_rejection_reason?: string | null
          onboarding_status?: Database["public"]["Enums"]["onboarding_status"]
          onboarding_submitted_at?: string | null
          phone?: string | null
          position?: string | null
          provider_id?: string | null
          salary?: number | null
          schads_employment_type?: string | null
          schads_level?: number | null
          schads_pay_point?: number | null
          super_fund_name?: string | null
          super_member_number?: string | null
          super_member_number_enc?: string | null
          super_member_number_mask?: string | null
          super_usi?: string | null
          super_usi_enc?: string | null
          super_usi_mask?: string | null
          tenant_id?: string
          updated_at?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "employees_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_location_id_fkey"
            columns: ["location_id"]
            isOneToOne: false
            referencedRelation: "locations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "employees_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      engagement_classifications: {
        Row: {
          care_plan_id: string
          client_id: string
          config_key: string
          created_at: string
          created_by: string | null
          effective_from: string
          effective_to: string | null
          hcp_level: number | null
          id: string
          management_type: string | null
          program: string
          reason: string | null
          sah_classification: number | null
          status: string
          support_coordination_level: number | null
          tenant_id: string
          version: number
        }
        Insert: {
          care_plan_id: string
          client_id: string
          config_key: string
          created_at?: string
          created_by?: string | null
          effective_from?: string
          effective_to?: string | null
          hcp_level?: number | null
          id?: string
          management_type?: string | null
          program: string
          reason?: string | null
          sah_classification?: number | null
          status?: string
          support_coordination_level?: number | null
          tenant_id: string
          version: number
        }
        Update: {
          care_plan_id?: string
          client_id?: string
          config_key?: string
          created_at?: string
          created_by?: string | null
          effective_from?: string
          effective_to?: string | null
          hcp_level?: number | null
          id?: string
          management_type?: string | null
          program?: string
          reason?: string | null
          sah_classification?: number | null
          status?: string
          support_coordination_level?: number | null
          tenant_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "engagement_classifications_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "engagement_classifications_config_key_fkey"
            columns: ["config_key"]
            isOneToOne: false
            referencedRelation: "classification_configs"
            referencedColumns: ["key"]
          },
        ]
      }
      engineering_changes: {
        Row: {
          approved_by: string | null
          change_type: string
          created_at: string
          created_by: string | null
          description: string | null
          effective_date: string | null
          id: string
          product_id: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          approved_by?: string | null
          change_type?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          effective_date?: string | null
          id?: string
          product_id?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          approved_by?: string | null
          change_type?: string
          created_at?: string
          created_by?: string | null
          description?: string | null
          effective_date?: string | null
          id?: string
          product_id?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "engineering_changes_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "engineering_changes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      enrollments: {
        Row: {
          completed_at: string | null
          course_id: string
          created_at: string
          enrolled_at: string
          id: string
          partner_id: string | null
          progress: number | null
          status: string
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          completed_at?: string | null
          course_id: string
          created_at?: string
          enrolled_at?: string
          id?: string
          partner_id?: string | null
          progress?: number | null
          status?: string
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          completed_at?: string | null
          course_id?: string
          created_at?: string
          enrolled_at?: string
          id?: string
          partner_id?: string | null
          progress?: number | null
          status?: string
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "enrollments_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "enrollments_user_id_profiles_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      entity_worker_invitations: {
        Row: {
          created_at: string
          email: string
          entity_id: string
          expires_at: string
          full_name: string | null
          id: string
          invited_by: string
          invitee_user_id: string | null
          responded_at: string | null
          status: string
          worker_role: string | null
          workspace_tenant_id: string | null
        }
        Insert: {
          created_at?: string
          email: string
          entity_id: string
          expires_at?: string
          full_name?: string | null
          id?: string
          invited_by: string
          invitee_user_id?: string | null
          responded_at?: string | null
          status?: string
          worker_role?: string | null
          workspace_tenant_id?: string | null
        }
        Update: {
          created_at?: string
          email?: string
          entity_id?: string
          expires_at?: string
          full_name?: string | null
          id?: string
          invited_by?: string
          invitee_user_id?: string | null
          responded_at?: string | null
          status?: string
          worker_role?: string | null
          workspace_tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "entity_worker_invitations_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
        ]
      }
      equipment: {
        Row: {
          assigned_to: string | null
          category: string | null
          created_at: string
          id: string
          location: string | null
          name: string
          notes: string | null
          purchase_date: string | null
          serial_number: string | null
          status: string
          tenant_id: string
          updated_at: string
          warranty_expiry: string | null
        }
        Insert: {
          assigned_to?: string | null
          category?: string | null
          created_at?: string
          id?: string
          location?: string | null
          name: string
          notes?: string | null
          purchase_date?: string | null
          serial_number?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          warranty_expiry?: string | null
        }
        Update: {
          assigned_to?: string | null
          category?: string | null
          created_at?: string
          id?: string
          location?: string | null
          name?: string
          notes?: string | null
          purchase_date?: string | null
          serial_number?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          warranty_expiry?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "equipment_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      error_logs: {
        Row: {
          action: string | null
          component: string | null
          error_msg: string
          id: string
          metadata: Json | null
          occurred_at: string
          stack: string | null
          tenant_id: string | null
          url: string | null
          user_id: string | null
        }
        Insert: {
          action?: string | null
          component?: string | null
          error_msg: string
          id?: string
          metadata?: Json | null
          occurred_at?: string
          stack?: string | null
          tenant_id?: string | null
          url?: string | null
          user_id?: string | null
        }
        Update: {
          action?: string | null
          component?: string | null
          error_msg?: string
          id?: string
          metadata?: Json | null
          occurred_at?: string
          stack?: string | null
          tenant_id?: string | null
          url?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "error_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      event_registrations: {
        Row: {
          attended: boolean
          created_at: string
          email: string | null
          event_id: string
          id: string
          name: string
          partner_id: string | null
          phone: string | null
          registered_at: string
          status: string
          tenant_id: string
        }
        Insert: {
          attended?: boolean
          created_at?: string
          email?: string | null
          event_id: string
          id?: string
          name: string
          partner_id?: string | null
          phone?: string | null
          registered_at?: string
          status?: string
          tenant_id: string
        }
        Update: {
          attended?: boolean
          created_at?: string
          email?: string | null
          event_id?: string
          id?: string
          name?: string
          partner_id?: string | null
          phone?: string | null
          registered_at?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "event_registrations_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "events"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "event_registrations_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "event_registrations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      event_subscriptions: {
        Row: {
          created_at: string
          event_name: string
          handler_config: Json
          handler_type: string
          id: string
          is_active: boolean
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          event_name: string
          handler_config?: Json
          handler_type?: string
          id?: string
          is_active?: boolean
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          event_name?: string
          handler_config?: Json
          handler_type?: string
          id?: string
          is_active?: boolean
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "event_subscriptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      events: {
        Row: {
          created_at: string
          created_by: string | null
          deleted_at: string | null
          description: string | null
          end_date: string | null
          id: string
          is_published: boolean
          location: string | null
          max_attendees: number | null
          name: string
          start_date: string
          status: string
          tenant_id: string
          ticket_price: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          end_date?: string | null
          id?: string
          is_published?: boolean
          location?: string | null
          max_attendees?: number | null
          name: string
          start_date: string
          status?: string
          tenant_id: string
          ticket_price?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          end_date?: string | null
          id?: string
          is_published?: boolean
          location?: string | null
          max_attendees?: number | null
          name?: string
          start_date?: string
          status?: string
          tenant_id?: string
          ticket_price?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      expenses: {
        Row: {
          amount: number
          approval_tier: string | null
          approved_at: string | null
          approved_by: string | null
          category: Database["public"]["Enums"]["expense_category"]
          created_at: string
          created_by: string | null
          description: string
          employee_id: string | null
          expense_date: string
          id: string
          notes: string | null
          receipt_path: string | null
          status: Database["public"]["Enums"]["expense_status"]
          tenant_id: string
          updated_at: string
        }
        Insert: {
          amount?: number
          approval_tier?: string | null
          approved_at?: string | null
          approved_by?: string | null
          category?: Database["public"]["Enums"]["expense_category"]
          created_at?: string
          created_by?: string | null
          description: string
          employee_id?: string | null
          expense_date?: string
          id?: string
          notes?: string | null
          receipt_path?: string | null
          status?: Database["public"]["Enums"]["expense_status"]
          tenant_id: string
          updated_at?: string
        }
        Update: {
          amount?: number
          approval_tier?: string | null
          approved_at?: string | null
          approved_by?: string | null
          category?: Database["public"]["Enums"]["expense_category"]
          created_at?: string
          created_by?: string | null
          description?: string
          employee_id?: string | null
          expense_date?: string
          id?: string
          notes?: string | null
          receipt_path?: string | null
          status?: Database["public"]["Enums"]["expense_status"]
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "expenses_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "expenses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      fairness_alerts: {
        Row: {
          acknowledged_at: string | null
          acknowledged_by: string | null
          alert_message: string
          alert_severity: string
          detected_at: string
          id: string
          metric_id: string | null
          ndis_notified: boolean
          resolution: string | null
          resolved_at: string | null
          tenant_id: string
        }
        Insert: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          alert_message: string
          alert_severity: string
          detected_at?: string
          id?: string
          metric_id?: string | null
          ndis_notified?: boolean
          resolution?: string | null
          resolved_at?: string | null
          tenant_id: string
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          alert_message?: string
          alert_severity?: string
          detected_at?: string
          id?: string
          metric_id?: string | null
          ndis_notified?: boolean
          resolution?: string | null
          resolved_at?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      fairness_metrics: {
        Row: {
          affiliated_value: number | null
          alert_threshold: number | null
          breached: boolean | null
          computed_at: string
          delta_pct: number | null
          entity_type: string
          id: string
          market_baseline_value: number | null
          metric_name: string
          non_affiliated_value: number | null
          period_end: string
          period_start: string
          published_at: string | null
          sample_size_affiliated: number | null
          sample_size_non_affiliated: number | null
          tenant_id: string
        }
        Insert: {
          affiliated_value?: number | null
          alert_threshold?: number | null
          breached?: boolean | null
          computed_at?: string
          delta_pct?: number | null
          entity_type: string
          id?: string
          market_baseline_value?: number | null
          metric_name: string
          non_affiliated_value?: number | null
          period_end: string
          period_start: string
          published_at?: string | null
          sample_size_affiliated?: number | null
          sample_size_non_affiliated?: number | null
          tenant_id: string
        }
        Update: {
          affiliated_value?: number | null
          alert_threshold?: number | null
          breached?: boolean | null
          computed_at?: string
          delta_pct?: number | null
          entity_type?: string
          id?: string
          market_baseline_value?: number | null
          metric_name?: string
          non_affiliated_value?: number | null
          period_end?: string
          period_start?: string
          published_at?: string | null
          sample_size_affiliated?: number | null
          sample_size_non_affiliated?: number | null
          tenant_id?: string
        }
        Relationships: []
      }
      family_portal_feedback: {
        Row: {
          client_id: string
          comments: string | null
          created_at: string
          id: string
          portal_user_id: string | null
          rating: string
          shift_id: string | null
          tenant_id: string
        }
        Insert: {
          client_id: string
          comments?: string | null
          created_at?: string
          id?: string
          portal_user_id?: string | null
          rating?: string
          shift_id?: string | null
          tenant_id: string
        }
        Update: {
          client_id?: string
          comments?: string | null
          created_at?: string
          id?: string
          portal_user_id?: string | null
          rating?: string
          shift_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "family_portal_feedback_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "family_portal_feedback_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "family_portal_feedback_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      family_portal_users: {
        Row: {
          access_token: string | null
          access_token_hash: string | null
          approval_status: string
          approved_at: string | null
          approved_by: string | null
          client_id: string | null
          created_at: string | null
          email: string
          expires_at: string | null
          guardian_id: string | null
          id: string
          is_active: boolean | null
          last_login: string | null
          last_used_at: string | null
          name: string
          relationship: string | null
          revoked_at: string | null
          tenant_id: string
          updated_at: string | null
          user_id: string | null
          verification_method: string | null
          verified_at: string | null
        }
        Insert: {
          access_token?: string | null
          access_token_hash?: string | null
          approval_status?: string
          approved_at?: string | null
          approved_by?: string | null
          client_id?: string | null
          created_at?: string | null
          email: string
          expires_at?: string | null
          guardian_id?: string | null
          id?: string
          is_active?: boolean | null
          last_login?: string | null
          last_used_at?: string | null
          name: string
          relationship?: string | null
          revoked_at?: string | null
          tenant_id: string
          updated_at?: string | null
          user_id?: string | null
          verification_method?: string | null
          verified_at?: string | null
        }
        Update: {
          access_token?: string | null
          access_token_hash?: string | null
          approval_status?: string
          approved_at?: string | null
          approved_by?: string | null
          client_id?: string | null
          created_at?: string | null
          email?: string
          expires_at?: string | null
          guardian_id?: string | null
          id?: string
          is_active?: boolean | null
          last_login?: string | null
          last_used_at?: string | null
          name?: string
          relationship?: string | null
          revoked_at?: string | null
          tenant_id?: string
          updated_at?: string | null
          user_id?: string | null
          verification_method?: string | null
          verified_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "family_portal_users_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "family_portal_users_guardian_id_fkey"
            columns: ["guardian_id"]
            isOneToOne: false
            referencedRelation: "childcare_guardians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "family_portal_users_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      family_verification_attempts: {
        Row: {
          attempted_at: string
          client_name: string | null
          id: string
          ip_address: string
          success: boolean
        }
        Insert: {
          attempted_at?: string
          client_name?: string | null
          id?: string
          ip_address: string
          success?: boolean
        }
        Update: {
          attempted_at?: string
          client_name?: string | null
          id?: string
          ip_address?: string
          success?: boolean
        }
        Relationships: []
      }
      feedback_submissions: {
        Row: {
          body: string
          created_at: string
          email: string | null
          id: string
          involvement:
            | Database["public"]["Enums"]["feedback_involvement"]
            | null
          is_confidential: boolean
          name: string | null
          phone: string | null
          resolved_at: string | null
          status: string
          submission_type: Database["public"]["Enums"]["feedback_submission_type"]
          tenant_id: string
          updated_at: string
        }
        Insert: {
          body: string
          created_at?: string
          email?: string | null
          id?: string
          involvement?:
            | Database["public"]["Enums"]["feedback_involvement"]
            | null
          is_confidential?: boolean
          name?: string | null
          phone?: string | null
          resolved_at?: string | null
          status?: string
          submission_type: Database["public"]["Enums"]["feedback_submission_type"]
          tenant_id: string
          updated_at?: string
        }
        Update: {
          body?: string
          created_at?: string
          email?: string | null
          id?: string
          involvement?:
            | Database["public"]["Enums"]["feedback_involvement"]
            | null
          is_confidential?: boolean
          name?: string | null
          phone?: string | null
          resolved_at?: string | null
          status?: string
          submission_type?: Database["public"]["Enums"]["feedback_submission_type"]
          tenant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      field_tasks: {
        Row: {
          assigned_to: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          location: string | null
          notes: string | null
          partner_id: string | null
          priority: string
          project_id: string | null
          scheduled_date: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          location?: string | null
          notes?: string | null
          partner_id?: string | null
          priority?: string
          project_id?: string | null
          scheduled_date?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          location?: string | null
          notes?: string | null
          partner_id?: string | null
          priority?: string
          project_id?: string | null
          scheduled_date?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "field_tasks_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "field_tasks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "field_tasks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      field_visibility_rules: {
        Row: {
          allowed_roles: string[]
          created_at: string
          entity: string
          field_path: string
          id: string
          reason: string | null
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          allowed_roles?: string[]
          created_at?: string
          entity: string
          field_path: string
          id?: string
          reason?: string | null
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          allowed_roles?: string[]
          created_at?: string
          entity?: string
          field_path?: string
          id?: string
          reason?: string | null
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "field_visibility_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      file_attachments: {
        Row: {
          created_at: string
          entity_id: string
          entity_type: string
          file_name: string
          file_path: string
          file_size: number | null
          id: string
          mime_type: string | null
          tenant_id: string
          uploaded_by: string | null
        }
        Insert: {
          created_at?: string
          entity_id: string
          entity_type: string
          file_name: string
          file_path: string
          file_size?: number | null
          id?: string
          mime_type?: string | null
          tenant_id: string
          uploaded_by?: string | null
        }
        Update: {
          created_at?: string
          entity_id?: string
          entity_type?: string
          file_name?: string
          file_path?: string
          file_size?: number | null
          id?: string
          mime_type?: string | null
          tenant_id?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "file_attachments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      form_attachments: {
        Row: {
          created_at: string
          id: string
          mime_type: string | null
          scan_status: Database["public"]["Enums"]["attachment_scan_status"]
          size_bytes: number | null
          storage_path: string
          submission_id: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          mime_type?: string | null
          scan_status?: Database["public"]["Enums"]["attachment_scan_status"]
          size_bytes?: number | null
          storage_path: string
          submission_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          mime_type?: string | null
          scan_status?: Database["public"]["Enums"]["attachment_scan_status"]
          size_bytes?: number | null
          storage_path?: string
          submission_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "form_attachments_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "form_submissions"
            referencedColumns: ["id"]
          },
        ]
      }
      form_submissions: {
        Row: {
          created_at: string
          created_by: string | null
          form_type: Database["public"]["Enums"]["form_type"]
          id: string
          idempotency_key: string | null
          ip: unknown
          participant_id: string | null
          payload: Json
          status: string
          submitted_at: string
          submitted_by_email: string | null
          tenant_id: string
          updated_at: string
          user_agent: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          form_type: Database["public"]["Enums"]["form_type"]
          id?: string
          idempotency_key?: string | null
          ip?: unknown
          participant_id?: string | null
          payload?: Json
          status?: string
          submitted_at?: string
          submitted_by_email?: string | null
          tenant_id: string
          updated_at?: string
          user_agent?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          form_type?: Database["public"]["Enums"]["form_type"]
          id?: string
          idempotency_key?: string | null
          ip?: unknown
          participant_id?: string | null
          payload?: Json
          status?: string
          submitted_at?: string
          submitted_by_email?: string | null
          tenant_id?: string
          updated_at?: string
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "form_submissions_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
        ]
      }
      forum_replies: {
        Row: {
          author_id: string | null
          body: string
          created_at: string
          id: string
          is_solution: boolean
          tenant_id: string
          topic_id: string
          updated_at: string
        }
        Insert: {
          author_id?: string | null
          body: string
          created_at?: string
          id?: string
          is_solution?: boolean
          tenant_id: string
          topic_id: string
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          body?: string
          created_at?: string
          id?: string
          is_solution?: boolean
          tenant_id?: string
          topic_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "forum_replies_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "forum_replies_topic_id_fkey"
            columns: ["topic_id"]
            isOneToOne: false
            referencedRelation: "forum_topics"
            referencedColumns: ["id"]
          },
        ]
      }
      forum_topics: {
        Row: {
          author_id: string | null
          body: string | null
          category: string | null
          created_at: string
          id: string
          is_locked: boolean
          is_pinned: boolean
          reply_count: number | null
          tenant_id: string
          title: string
          updated_at: string
          views: number | null
        }
        Insert: {
          author_id?: string | null
          body?: string | null
          category?: string | null
          created_at?: string
          id?: string
          is_locked?: boolean
          is_pinned?: boolean
          reply_count?: number | null
          tenant_id: string
          title: string
          updated_at?: string
          views?: number | null
        }
        Update: {
          author_id?: string | null
          body?: string | null
          category?: string | null
          created_at?: string
          id?: string
          is_locked?: boolean
          is_pinned?: boolean
          reply_count?: number | null
          tenant_id?: string
          title?: string
          updated_at?: string
          views?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "forum_topics_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      funding_buckets: {
        Row: {
          allocated_amount: number
          care_plan_id: string | null
          category_code: string | null
          category_name: string
          client_id: string
          committed_amount: number
          created_at: string
          effective_from: string | null
          effective_until: string | null
          id: string
          is_active: boolean | null
          is_demo_data: boolean
          is_quoted: boolean
          is_stated_support: boolean
          review_status: string
          segment: string
          spent_amount: number
          support_category:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          allocated_amount?: number
          care_plan_id?: string | null
          category_code?: string | null
          category_name: string
          client_id: string
          committed_amount?: number
          created_at?: string
          effective_from?: string | null
          effective_until?: string | null
          id?: string
          is_active?: boolean | null
          is_demo_data?: boolean
          is_quoted?: boolean
          is_stated_support?: boolean
          review_status?: string
          segment?: string
          spent_amount?: number
          support_category?:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          allocated_amount?: number
          care_plan_id?: string | null
          category_code?: string | null
          category_name?: string
          client_id?: string
          committed_amount?: number
          created_at?: string
          effective_from?: string | null
          effective_until?: string | null
          id?: string
          is_active?: boolean | null
          is_demo_data?: boolean
          is_quoted?: boolean
          is_stated_support?: boolean
          review_status?: string
          segment?: string
          spent_amount?: number
          support_category?:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "funding_buckets_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "funding_buckets_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "funding_buckets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      funding_periods: {
        Row: {
          care_plan_id: string
          carryover_in: number
          client_id: string | null
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          period_end: string
          period_start: string
          released_amount: number
          rolled_over_at: string | null
          sequence: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          care_plan_id: string
          carryover_in?: number
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          period_end: string
          period_start: string
          released_amount?: number
          rolled_over_at?: string | null
          sequence: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          care_plan_id?: string
          carryover_in?: number
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          period_end?: string
          period_start?: string
          released_amount?: number
          rolled_over_at?: string | null
          sequence?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "funding_periods_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "funding_periods_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "funding_periods_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      geofence_violations: {
        Row: {
          action_taken: string
          allowed_radius_meters: number
          client_id: string | null
          client_lat: number | null
          client_lng: number | null
          created_at: string
          distance_meters: number
          employee_id: string | null
          id: string
          shift_id: string | null
          tenant_id: string
          worker_lat: number
          worker_lng: number
        }
        Insert: {
          action_taken?: string
          allowed_radius_meters?: number
          client_id?: string | null
          client_lat?: number | null
          client_lng?: number | null
          created_at?: string
          distance_meters: number
          employee_id?: string | null
          id?: string
          shift_id?: string | null
          tenant_id: string
          worker_lat: number
          worker_lng: number
        }
        Update: {
          action_taken?: string
          allowed_radius_meters?: number
          client_id?: string | null
          client_lat?: number | null
          client_lng?: number | null
          created_at?: string
          distance_meters?: number
          employee_id?: string | null
          id?: string
          shift_id?: string | null
          tenant_id?: string
          worker_lat?: number
          worker_lng?: number
        }
        Relationships: [
          {
            foreignKeyName: "geofence_violations_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "geofence_violations_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "geofence_violations_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "geofence_violations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      hcp_price_guide: {
        Row: {
          client_contribution: number
          created_at: string
          effective_from: string | null
          effective_to: string | null
          extraction_confidence: number | null
          government_subsidy_rate: number
          hcp_level: number
          id: string
          is_active: boolean
          price_per_unit: number
          review_status: string
          service_category: string
          service_code: string
          service_name: string
          source: string | null
          source_document_path: string | null
          tenant_id: string
          unit: string
          updated_at: string
        }
        Insert: {
          client_contribution?: number
          created_at?: string
          effective_from?: string | null
          effective_to?: string | null
          extraction_confidence?: number | null
          government_subsidy_rate?: number
          hcp_level?: number
          id?: string
          is_active?: boolean
          price_per_unit?: number
          review_status?: string
          service_category?: string
          service_code: string
          service_name: string
          source?: string | null
          source_document_path?: string | null
          tenant_id: string
          unit?: string
          updated_at?: string
        }
        Update: {
          client_contribution?: number
          created_at?: string
          effective_from?: string | null
          effective_to?: string | null
          extraction_confidence?: number | null
          government_subsidy_rate?: number
          hcp_level?: number
          id?: string
          is_active?: boolean
          price_per_unit?: number
          review_status?: string
          service_category?: string
          service_code?: string
          service_name?: string
          source?: string | null
          source_document_path?: string | null
          tenant_id?: string
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hcp_price_guide_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      idempotency_keys: {
        Row: {
          action: string
          created_at: string
          expires_at: string
          key: string
          result: Json | null
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          expires_at?: string
          key: string
          result?: Json | null
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          expires_at?: string
          key?: string
          result?: Json | null
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "idempotency_keys_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      incident_categories: {
        Row: {
          code: string
          created_at: string
          id: string
          is_active: boolean
          is_reportable: boolean
          label: string
          priority: number | null
          program: string
          source: string | null
          verified_at: string | null
        }
        Insert: {
          code: string
          created_at?: string
          id?: string
          is_active?: boolean
          is_reportable?: boolean
          label: string
          priority?: number | null
          program: string
          source?: string | null
          verified_at?: string | null
        }
        Update: {
          code?: string
          created_at?: string
          id?: string
          is_active?: boolean
          is_reportable?: boolean
          label?: string
          priority?: number | null
          program?: string
          source?: string | null
          verified_at?: string | null
        }
        Relationships: []
      }
      incidents: {
        Row: {
          assigned_to: string | null
          became_aware_at: string | null
          care_plan_id: string | null
          category_code: string | null
          client_id: string
          commission_reference: string | null
          created_at: string | null
          description: string
          employee_id: string | null
          engagement_classification_id: string | null
          follow_up_notes: string | null
          follow_up_required: boolean | null
          id: string
          immediate_action_taken: string | null
          in_connection_with_supports: boolean | null
          incident_type: string
          investigation_notes: string | null
          is_demo_data: boolean
          location: string | null
          notification_due_at: string | null
          notified_at: string | null
          notifier_contact: string | null
          notifier_name: string | null
          notifier_role: string | null
          occurred_at: string | null
          police_reference: string | null
          police_reported: boolean | null
          program: string | null
          reportable_category:
            | Database["public"]["Enums"]["ndis_reportable_incident_category"]
            | null
          reported_at: string | null
          reported_to: string | null
          requires_review: boolean
          resolution_date: string | null
          resolution_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          severity: string
          shift_id: string | null
          source: string
          source_channel: string | null
          source_compliance_record_id: string | null
          source_submission_id: string | null
          status: string
          tenant_id: string
          triage_reason: string | null
          triage_status: string
          updated_at: string | null
          witnesses: string | null
        }
        Insert: {
          assigned_to?: string | null
          became_aware_at?: string | null
          care_plan_id?: string | null
          category_code?: string | null
          client_id: string
          commission_reference?: string | null
          created_at?: string | null
          description: string
          employee_id?: string | null
          engagement_classification_id?: string | null
          follow_up_notes?: string | null
          follow_up_required?: boolean | null
          id?: string
          immediate_action_taken?: string | null
          in_connection_with_supports?: boolean | null
          incident_type?: string
          investigation_notes?: string | null
          is_demo_data?: boolean
          location?: string | null
          notification_due_at?: string | null
          notified_at?: string | null
          notifier_contact?: string | null
          notifier_name?: string | null
          notifier_role?: string | null
          occurred_at?: string | null
          police_reference?: string | null
          police_reported?: boolean | null
          program?: string | null
          reportable_category?:
            | Database["public"]["Enums"]["ndis_reportable_incident_category"]
            | null
          reported_at?: string | null
          reported_to?: string | null
          requires_review?: boolean
          resolution_date?: string | null
          resolution_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          severity?: string
          shift_id?: string | null
          source?: string
          source_channel?: string | null
          source_compliance_record_id?: string | null
          source_submission_id?: string | null
          status?: string
          tenant_id: string
          triage_reason?: string | null
          triage_status?: string
          updated_at?: string | null
          witnesses?: string | null
        }
        Update: {
          assigned_to?: string | null
          became_aware_at?: string | null
          care_plan_id?: string | null
          category_code?: string | null
          client_id?: string
          commission_reference?: string | null
          created_at?: string | null
          description?: string
          employee_id?: string | null
          engagement_classification_id?: string | null
          follow_up_notes?: string | null
          follow_up_required?: boolean | null
          id?: string
          immediate_action_taken?: string | null
          in_connection_with_supports?: boolean | null
          incident_type?: string
          investigation_notes?: string | null
          is_demo_data?: boolean
          location?: string | null
          notification_due_at?: string | null
          notified_at?: string | null
          notifier_contact?: string | null
          notifier_name?: string | null
          notifier_role?: string | null
          occurred_at?: string | null
          police_reference?: string | null
          police_reported?: boolean | null
          program?: string | null
          reportable_category?:
            | Database["public"]["Enums"]["ndis_reportable_incident_category"]
            | null
          reported_at?: string | null
          reported_to?: string | null
          requires_review?: boolean
          resolution_date?: string | null
          resolution_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          severity?: string
          shift_id?: string | null
          source?: string
          source_channel?: string | null
          source_compliance_record_id?: string | null
          source_submission_id?: string | null
          status?: string
          tenant_id?: string
          triage_reason?: string | null
          triage_status?: string
          updated_at?: string | null
          witnesses?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "incidents_assigned_to_fkey"
            columns: ["assigned_to"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_engagement_classification_id_fkey"
            columns: ["engagement_classification_id"]
            isOneToOne: false
            referencedRelation: "engagement_classifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_source_compliance_record_id_fkey"
            columns: ["source_compliance_record_id"]
            isOneToOne: false
            referencedRelation: "shift_compliance_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_source_submission_id_fkey"
            columns: ["source_submission_id"]
            isOneToOne: false
            referencedRelation: "form_submissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "incidents_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_status: {
        Row: {
          created_at: string
          display_name: string
          display_order: number
          docs_url: string | null
          id: string
          integration_key: string
          state: string
          status_message: string
          updated_at: string
          updated_by: string | null
          user_action: string | null
        }
        Insert: {
          created_at?: string
          display_name: string
          display_order?: number
          docs_url?: string | null
          id?: string
          integration_key: string
          state: string
          status_message: string
          updated_at?: string
          updated_by?: string | null
          user_action?: string | null
        }
        Update: {
          created_at?: string
          display_name?: string
          display_order?: number
          docs_url?: string | null
          id?: string
          integration_key?: string
          state?: string
          status_message?: string
          updated_at?: string
          updated_by?: string | null
          user_action?: string | null
        }
        Relationships: []
      }
      invoice_adjustments: {
        Row: {
          adjustment_type: string
          amount: number
          created_at: string
          created_by: string | null
          id: string
          invoice_id: string
          reason: string
          tenant_id: string
        }
        Insert: {
          adjustment_type?: string
          amount: number
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id: string
          reason: string
          tenant_id: string
        }
        Update: {
          adjustment_type?: string
          amount?: number
          created_at?: string
          created_by?: string | null
          id?: string
          invoice_id?: string
          reason?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_adjustments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_adjustments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_counters: {
        Row: {
          last_value: number
          prefix: string
          tenant_id: string
        }
        Insert: {
          last_value?: number
          prefix: string
          tenant_id: string
        }
        Update: {
          last_value?: number
          prefix?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_counters_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_items: {
        Row: {
          created_at: string
          description: string | null
          id: string
          invoice_id: string
          product_id: string | null
          quantity: number
          total: number
          unit_price: number
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          invoice_id: string
          product_id?: string | null
          quantity?: number
          total?: number
          unit_price?: number
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          invoice_id?: string
          product_id?: string | null
          quantity?: number
          total?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_line_items: {
        Row: {
          created_at: string
          description: string
          gst_treatment:
            | Database["public"]["Enums"]["ndis_gst_treatment"]
            | null
          id: string
          invoice_id: string
          is_demo_data: boolean
          quantity: number
          service_date: string | null
          sort_order: number | null
          subtotal: number | null
          support_item_number: string | null
          tax_rate: number
          tenant_id: string
          unit: string | null
          unit_price: number
        }
        Insert: {
          created_at?: string
          description: string
          gst_treatment?:
            | Database["public"]["Enums"]["ndis_gst_treatment"]
            | null
          id?: string
          invoice_id: string
          is_demo_data?: boolean
          quantity?: number
          service_date?: string | null
          sort_order?: number | null
          subtotal?: number | null
          support_item_number?: string | null
          tax_rate?: number
          tenant_id: string
          unit?: string | null
          unit_price?: number
        }
        Update: {
          created_at?: string
          description?: string
          gst_treatment?:
            | Database["public"]["Enums"]["ndis_gst_treatment"]
            | null
          id?: string
          invoice_id?: string
          is_demo_data?: boolean
          quantity?: number
          service_date?: string | null
          sort_order?: number | null
          subtotal?: number | null
          support_item_number?: string | null
          tax_rate?: number
          tenant_id?: string
          unit?: string | null
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_line_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_line_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_references: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          label: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          label: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          label?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoice_references_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_settings: {
        Row: {
          account_number: string | null
          bank_name: string | null
          brand_color: string | null
          bsb: string | null
          client_abn_label: string | null
          company_address: string | null
          company_email: string | null
          company_name: string | null
          company_phone: string | null
          created_at: string
          custom_fields: Json | null
          description_label: string | null
          footer_text: string | null
          id: string
          logo_url: string | null
          payment_method: string | null
          tax_label: string | null
          tax_number: string | null
          template: string | null
          tenant_id: string
          updated_at: string
          visible_fields: Json | null
        }
        Insert: {
          account_number?: string | null
          bank_name?: string | null
          brand_color?: string | null
          bsb?: string | null
          client_abn_label?: string | null
          company_address?: string | null
          company_email?: string | null
          company_name?: string | null
          company_phone?: string | null
          created_at?: string
          custom_fields?: Json | null
          description_label?: string | null
          footer_text?: string | null
          id?: string
          logo_url?: string | null
          payment_method?: string | null
          tax_label?: string | null
          tax_number?: string | null
          template?: string | null
          tenant_id: string
          updated_at?: string
          visible_fields?: Json | null
        }
        Update: {
          account_number?: string | null
          bank_name?: string | null
          brand_color?: string | null
          bsb?: string | null
          client_abn_label?: string | null
          company_address?: string | null
          company_email?: string | null
          company_name?: string | null
          company_phone?: string | null
          created_at?: string
          custom_fields?: Json | null
          description_label?: string | null
          footer_text?: string | null
          id?: string
          logo_url?: string | null
          payment_method?: string | null
          tax_label?: string | null
          tax_number?: string | null
          template?: string | null
          tenant_id?: string
          updated_at?: string
          visible_fields?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      invoices: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          contact_id: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          due_date: string | null
          engagement_classification_id: string | null
          external_id: string | null
          external_provider: string | null
          funding_source: string | null
          guardian_id: string | null
          id: string
          invoice_number: string
          invoice_type: string
          is_demo_data: boolean
          is_locked: boolean | null
          issued_date: string
          locked_at: string | null
          notes: string | null
          order_id: string | null
          partner_id: string | null
          reference: string | null
          source_id: string | null
          source_type: string | null
          status: Database["public"]["Enums"]["invoice_status"]
          subtotal: number
          tax_amount: number
          tenant_id: string
          total: number
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          contact_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          due_date?: string | null
          engagement_classification_id?: string | null
          external_id?: string | null
          external_provider?: string | null
          funding_source?: string | null
          guardian_id?: string | null
          id?: string
          invoice_number: string
          invoice_type?: string
          is_demo_data?: boolean
          is_locked?: boolean | null
          issued_date?: string
          locked_at?: string | null
          notes?: string | null
          order_id?: string | null
          partner_id?: string | null
          reference?: string | null
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          subtotal?: number
          tax_amount?: number
          tenant_id: string
          total?: number
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          contact_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          due_date?: string | null
          engagement_classification_id?: string | null
          external_id?: string | null
          external_provider?: string | null
          funding_source?: string | null
          guardian_id?: string | null
          id?: string
          invoice_number?: string
          invoice_type?: string
          is_demo_data?: boolean
          is_locked?: boolean | null
          issued_date?: string
          locked_at?: string | null
          notes?: string | null
          order_id?: string | null
          partner_id?: string | null
          reference?: string | null
          source_id?: string | null
          source_type?: string | null
          status?: Database["public"]["Enums"]["invoice_status"]
          subtotal?: number
          tax_amount?: number
          tenant_id?: string
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "invoices_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "crm_contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_engagement_classification_id_fkey"
            columns: ["engagement_classification_id"]
            isOneToOne: false
            referencedRelation: "engagement_classifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_guardian_id_fkey"
            columns: ["guardian_id"]
            isOneToOne: false
            referencedRelation: "childcare_guardians"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "sales_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ip_allowlists: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          ip_address: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          ip_address: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          ip_address?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ip_allowlists_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      job_positions: {
        Row: {
          created_at: string
          closes_at: string | null
          created_by: string | null
          deleted_at: string | null
          department: string | null
          description: string | null
          employment_type: string
          id: string
          is_published: boolean
          location: string | null
          published_at: string | null
          requirements: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          created_at?: string
          closes_at?: string | null
          created_by?: string | null
          deleted_at?: string | null
          department?: string | null
          description?: string | null
          employment_type?: string
          id?: string
          is_published?: boolean
          location?: string | null
          published_at?: string | null
          requirements?: string | null
          status?: string
          updated_by?: string | null
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          closes_at?: string | null
          created_by?: string | null
          deleted_at?: string | null
          department?: string | null
          description?: string | null
          employment_type?: string
          id?: string
          is_published?: boolean
          location?: string | null
          published_at?: string | null
          requirements?: string | null
          status?: string
          updated_by?: string | null
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_positions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      km_reimbursements: {
        Row: {
          added_to_client_billing: boolean | null
          added_to_payroll: boolean | null
          client_id: string | null
          created_at: string
          distance_km: number
          employee_id: string
          id: string
          idempotency_key: string | null
          invoice_id: string | null
          payroll_run_id: string | null
          rate_per_km: number
          shift_id: string | null
          tenant_id: string
          total_amount: number
        }
        Insert: {
          added_to_client_billing?: boolean | null
          added_to_payroll?: boolean | null
          client_id?: string | null
          created_at?: string
          distance_km: number
          employee_id: string
          id?: string
          idempotency_key?: string | null
          invoice_id?: string | null
          payroll_run_id?: string | null
          rate_per_km?: number
          shift_id?: string | null
          tenant_id: string
          total_amount: number
        }
        Update: {
          added_to_client_billing?: boolean | null
          added_to_payroll?: boolean | null
          client_id?: string | null
          created_at?: string
          distance_km?: number
          employee_id?: string
          id?: string
          idempotency_key?: string | null
          invoice_id?: string | null
          payroll_run_id?: string | null
          rate_per_km?: number
          shift_id?: string | null
          tenant_id?: string
          total_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "km_reimbursements_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "km_reimbursements_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "km_reimbursements_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "km_reimbursements_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "km_reimbursements_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      knowledge_articles: {
        Row: {
          article_schema: Json | null
          author_placeholder: Json | null
          base_article_slug: string | null
          body: string | null
          breadcrumb_schema: Json | null
          category: string | null
          content_html: string | null
          content_quality_flags: Json | null
          created_at: string
          created_by: string | null
          cta_service_pages: Json | null
          deleted_at: string | null
          enriched_at: string | null
          enrichment_source: string | null
          excerpt: string | null
          faq_schema: Json | null
          faqs: Json | null
          focus_keyword: string | null
          hero_image_alt: string | null
          id: string
          is_demo_data: boolean
          is_public: boolean
          is_published: boolean
          key_takeaways: Json | null
          local_business_schema: Json | null
          meta_description: string | null
          published_at: string | null
          reading_time_min: number | null
          related_article_topics: Json | null
          search_intent: string | null
          secondary_keywords: Json | null
          seo_mode: string | null
          seo_title: string | null
          sitemap_metadata: Json | null
          slug: string | null
          table_of_contents: Json | null
          target_geography: Json | null
          target_regions: Json | null
          target_states: Json | null
          target_suburbs: Json | null
          tenant_id: string
          title: string
          updated_at: string
          url_path: string | null
          views: number | null
          word_count: number | null
        }
        Insert: {
          article_schema?: Json | null
          author_placeholder?: Json | null
          base_article_slug?: string | null
          body?: string | null
          breadcrumb_schema?: Json | null
          category?: string | null
          content_html?: string | null
          content_quality_flags?: Json | null
          created_at?: string
          created_by?: string | null
          cta_service_pages?: Json | null
          deleted_at?: string | null
          enriched_at?: string | null
          enrichment_source?: string | null
          excerpt?: string | null
          faq_schema?: Json | null
          faqs?: Json | null
          focus_keyword?: string | null
          hero_image_alt?: string | null
          id?: string
          is_demo_data?: boolean
          is_public?: boolean
          is_published?: boolean
          key_takeaways?: Json | null
          local_business_schema?: Json | null
          meta_description?: string | null
          published_at?: string | null
          reading_time_min?: number | null
          related_article_topics?: Json | null
          search_intent?: string | null
          secondary_keywords?: Json | null
          seo_mode?: string | null
          seo_title?: string | null
          sitemap_metadata?: Json | null
          slug?: string | null
          table_of_contents?: Json | null
          target_geography?: Json | null
          target_regions?: Json | null
          target_states?: Json | null
          target_suburbs?: Json | null
          tenant_id: string
          title: string
          updated_at?: string
          url_path?: string | null
          views?: number | null
          word_count?: number | null
        }
        Update: {
          article_schema?: Json | null
          author_placeholder?: Json | null
          base_article_slug?: string | null
          body?: string | null
          breadcrumb_schema?: Json | null
          category?: string | null
          content_html?: string | null
          content_quality_flags?: Json | null
          created_at?: string
          created_by?: string | null
          cta_service_pages?: Json | null
          deleted_at?: string | null
          enriched_at?: string | null
          enrichment_source?: string | null
          excerpt?: string | null
          faq_schema?: Json | null
          faqs?: Json | null
          focus_keyword?: string | null
          hero_image_alt?: string | null
          id?: string
          is_demo_data?: boolean
          is_public?: boolean
          is_published?: boolean
          key_takeaways?: Json | null
          local_business_schema?: Json | null
          meta_description?: string | null
          published_at?: string | null
          reading_time_min?: number | null
          related_article_topics?: Json | null
          search_intent?: string | null
          secondary_keywords?: Json | null
          seo_mode?: string | null
          seo_title?: string | null
          sitemap_metadata?: Json | null
          slug?: string | null
          table_of_contents?: Json | null
          target_geography?: Json | null
          target_regions?: Json | null
          target_states?: Json | null
          target_suburbs?: Json | null
          tenant_id?: string
          title?: string
          updated_at?: string
          url_path?: string | null
          views?: number | null
          word_count?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "knowledge_articles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      leads: {
        Row: {
          assigned_to: string | null
          company: string | null
          converted_deal_id: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          email: string | null
          id: string
          name: string
          partner_id: string | null
          phone: string | null
          source: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          company?: string | null
          converted_deal_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          name: string
          partner_id?: string | null
          phone?: string | null
          source?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          company?: string | null
          converted_deal_id?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          name?: string
          partner_id?: string | null
          phone?: string | null
          source?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "leads_converted_deal_id_fkey"
            columns: ["converted_deal_id"]
            isOneToOne: false
            referencedRelation: "crm_deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leads_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      leave_requests: {
        Row: {
          created_at: string
          employee_id: string
          end_date: string
          id: string
          reason: string | null
          reviewed_by: string | null
          start_date: string
          status: Database["public"]["Enums"]["leave_status"]
          tenant_id: string
          type: Database["public"]["Enums"]["leave_type"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          employee_id: string
          end_date: string
          id?: string
          reason?: string | null
          reviewed_by?: string | null
          start_date: string
          status?: Database["public"]["Enums"]["leave_status"]
          tenant_id: string
          type?: Database["public"]["Enums"]["leave_type"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          employee_id?: string
          end_date?: string
          id?: string
          reason?: string | null
          reviewed_by?: string | null
          start_date?: string
          status?: Database["public"]["Enums"]["leave_status"]
          tenant_id?: string
          type?: Database["public"]["Enums"]["leave_type"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "leave_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "leave_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      legal_holds: {
        Row: {
          created_at: string
          created_by: string | null
          entity_id: string
          entity_type: string
          id: string
          reason: string
          released_at: string | null
          released_by: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          entity_id: string
          entity_type: string
          id?: string
          reason: string
          released_at?: string | null
          released_by?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          entity_id?: string
          entity_type?: string
          id?: string
          reason?: string
          released_at?: string | null
          released_by?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "legal_holds_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      lessons: {
        Row: {
          content: string | null
          course_id: string
          created_at: string
          duration_minutes: number | null
          id: string
          sort_order: number | null
          title: string
          updated_at: string
          video_url: string | null
        }
        Insert: {
          content?: string | null
          course_id: string
          created_at?: string
          duration_minutes?: number | null
          id?: string
          sort_order?: number | null
          title: string
          updated_at?: string
          video_url?: string | null
        }
        Update: {
          content?: string | null
          course_id?: string
          created_at?: string
          duration_minutes?: number | null
          id?: string
          sort_order?: number | null
          title?: string
          updated_at?: string
          video_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lessons_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      locations: {
        Row: {
          address_line: string | null
          code: string | null
          created_at: string
          created_by: string | null
          email: string | null
          id: string
          is_active: boolean
          name: string
          notes: string | null
          phone: string | null
          postcode: string | null
          state: string | null
          suburb: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          address_line?: string | null
          code?: string | null
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          is_active?: boolean
          name: string
          notes?: string | null
          phone?: string | null
          postcode?: string | null
          state?: string | null
          suburb?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          address_line?: string | null
          code?: string | null
          created_at?: string
          created_by?: string | null
          email?: string | null
          id?: string
          is_active?: boolean
          name?: string
          notes?: string | null
          phone?: string | null
          postcode?: string | null
          state?: string | null
          suburb?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "locations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      maintenance_requests: {
        Row: {
          assigned_to: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          description: string | null
          equipment_id: string | null
          id: string
          priority: string
          request_type: string
          scheduled_date: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          equipment_id?: string | null
          id?: string
          priority?: string
          request_type?: string
          scheduled_date?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          equipment_id?: string | null
          id?: string
          priority?: string
          request_type?: string
          scheduled_date?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "maintenance_requests_equipment_id_fkey"
            columns: ["equipment_id"]
            isOneToOne: false
            referencedRelation: "equipment"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "maintenance_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      manufacturing_orders: {
        Row: {
          bom_id: string
          completed_date: string | null
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          order_number: string
          product_id: string
          quantity: number
          scheduled_date: string | null
          status: Database["public"]["Enums"]["mo_status"]
          tenant_id: string
          updated_at: string
        }
        Insert: {
          bom_id: string
          completed_date?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          order_number: string
          product_id: string
          quantity?: number
          scheduled_date?: string | null
          status?: Database["public"]["Enums"]["mo_status"]
          tenant_id: string
          updated_at?: string
        }
        Update: {
          bom_id?: string
          completed_date?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          order_number?: string
          product_id?: string
          quantity?: number
          scheduled_date?: string | null
          status?: Database["public"]["Enums"]["mo_status"]
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "manufacturing_orders_bom_id_fkey"
            columns: ["bom_id"]
            isOneToOne: false
            referencedRelation: "bill_of_materials"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_orders_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "manufacturing_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      medications: {
        Row: {
          allergy_override_ack: boolean
          allergy_override_detail: string | null
          client_id: string
          created_at: string | null
          dosage: string | null
          end_date: string | null
          frequency: string | null
          id: string
          instructions: string | null
          is_active: boolean | null
          is_prn: boolean | null
          medication_name: string
          prescriber: string | null
          route: string | null
          start_date: string | null
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          allergy_override_ack?: boolean
          allergy_override_detail?: string | null
          client_id: string
          created_at?: string | null
          dosage?: string | null
          end_date?: string | null
          frequency?: string | null
          id?: string
          instructions?: string | null
          is_active?: boolean | null
          is_prn?: boolean | null
          medication_name: string
          prescriber?: string | null
          route?: string | null
          start_date?: string | null
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          allergy_override_ack?: boolean
          allergy_override_detail?: string | null
          client_id?: string
          created_at?: string | null
          dosage?: string | null
          end_date?: string | null
          frequency?: string | null
          id?: string
          instructions?: string | null
          is_active?: boolean | null
          is_prn?: boolean | null
          medication_name?: string
          prescriber?: string | null
          route?: string | null
          start_date?: string | null
          tenant_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "medications_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "medications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      mentions: {
        Row: {
          context: string | null
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          is_read: boolean
          mentioned_by: string
          mentioned_user_id: string
          tenant_id: string
        }
        Insert: {
          context?: string | null
          created_at?: string
          entity_id: string
          entity_type: string
          id?: string
          is_read?: boolean
          mentioned_by: string
          mentioned_user_id: string
          tenant_id: string
        }
        Update: {
          context?: string | null
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          is_read?: boolean
          mentioned_by?: string
          mentioned_user_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "mentions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      message_threads: {
        Row: {
          client_id: string | null
          created_at: string
          created_by: string
          id: string
          is_encrypted: boolean | null
          shift_id: string | null
          tenant_id: string
          thread_type: string
          title: string | null
          updated_at: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          created_by: string
          id?: string
          is_encrypted?: boolean | null
          shift_id?: string | null
          tenant_id: string
          thread_type?: string
          title?: string | null
          updated_at?: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          created_by?: string
          id?: string
          is_encrypted?: boolean | null
          shift_id?: string | null
          tenant_id?: string
          thread_type?: string
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "message_threads_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_threads_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "message_threads_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      module_sessions: {
        Row: {
          action: string
          created_at: string
          data: Json | null
          entity_id: string | null
          entity_type: string | null
          execution_trace_id: string | null
          id: string
          ip_address: string | null
          module: string
          tenant_id: string
          user_id: string
        }
        Insert: {
          action: string
          created_at?: string
          data?: Json | null
          entity_id?: string | null
          entity_type?: string | null
          execution_trace_id?: string | null
          id?: string
          ip_address?: string | null
          module: string
          tenant_id: string
          user_id: string
        }
        Update: {
          action?: string
          created_at?: string
          data?: Json | null
          entity_id?: string | null
          entity_type?: string | null
          execution_trace_id?: string | null
          id?: string
          ip_address?: string | null
          module?: string
          tenant_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "module_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      module_tier_config: {
        Row: {
          created_at: string
          id: string
          is_default: boolean
          module_id: string
          tier: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_default?: boolean
          module_id: string
          tier: string
        }
        Update: {
          created_at?: string
          id?: string
          is_default?: boolean
          module_id?: string
          tier?: string
        }
        Relationships: []
      }
      ndis_claim_events: {
        Row: {
          claim_id: string | null
          claim_reference: string | null
          created_at: string
          created_by: string | null
          detail: Json | null
          event_type: string
          from_status: string | null
          id: string
          tenant_id: string
          to_status: string
        }
        Insert: {
          claim_id?: string | null
          claim_reference?: string | null
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type: string
          from_status?: string | null
          id?: string
          tenant_id: string
          to_status: string
        }
        Update: {
          claim_id?: string | null
          claim_reference?: string | null
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string
          from_status?: string | null
          id?: string
          tenant_id?: string
          to_status?: string
        }
        Relationships: []
      }
      ndis_claims: {
        Row: {
          abn: string | null
          authorised_by: string | null
          cancellation_reason: string | null
          claim_date: string | null
          claim_reference: string | null
          claim_type: string | null
          client_id: string
          created_at: string | null
          engagement_classification_id: string | null
          evidence_note: string | null
          funding_period_id: string | null
          gst_code: string | null
          hours: number | null
          id: string
          in_kind_funding_program: string | null
          invoice_id: string | null
          ndis_number: string | null
          ndis_number_enc: string | null
          ndis_number_mask: string | null
          notes: string | null
          participant_approved: string | null
          payment_amount: number | null
          payment_status: string | null
          price_cap_at_claim: number | null
          price_cap_verified: boolean | null
          proda_response: Json | null
          quantity: number | null
          reconciled_at: string | null
          registration_number: string | null
          reject_cause: string | null
          reject_code: string | null
          reject_group_key: string | null
          reject_reason: string | null
          service_booking_id: string | null
          shift_id: string | null
          status: string | null
          submitted_at: string | null
          support_item_number: string
          supports_delivered_from: string | null
          supports_delivered_to: string | null
          tenant_id: string
          total: number | null
          unit_price: number | null
          updated_at: string | null
        }
        Insert: {
          abn?: string | null
          authorised_by?: string | null
          cancellation_reason?: string | null
          claim_date?: string | null
          claim_reference?: string | null
          claim_type?: string | null
          client_id: string
          created_at?: string | null
          engagement_classification_id?: string | null
          evidence_note?: string | null
          funding_period_id?: string | null
          gst_code?: string | null
          hours?: number | null
          id?: string
          in_kind_funding_program?: string | null
          invoice_id?: string | null
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          notes?: string | null
          participant_approved?: string | null
          payment_amount?: number | null
          payment_status?: string | null
          price_cap_at_claim?: number | null
          price_cap_verified?: boolean | null
          proda_response?: Json | null
          quantity?: number | null
          reconciled_at?: string | null
          registration_number?: string | null
          reject_cause?: string | null
          reject_code?: string | null
          reject_group_key?: string | null
          reject_reason?: string | null
          service_booking_id?: string | null
          shift_id?: string | null
          status?: string | null
          submitted_at?: string | null
          support_item_number: string
          supports_delivered_from?: string | null
          supports_delivered_to?: string | null
          tenant_id: string
          total?: number | null
          unit_price?: number | null
          updated_at?: string | null
        }
        Update: {
          abn?: string | null
          authorised_by?: string | null
          cancellation_reason?: string | null
          claim_date?: string | null
          claim_reference?: string | null
          claim_type?: string | null
          client_id?: string
          created_at?: string | null
          engagement_classification_id?: string | null
          evidence_note?: string | null
          funding_period_id?: string | null
          gst_code?: string | null
          hours?: number | null
          id?: string
          in_kind_funding_program?: string | null
          invoice_id?: string | null
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          notes?: string | null
          participant_approved?: string | null
          payment_amount?: number | null
          payment_status?: string | null
          price_cap_at_claim?: number | null
          price_cap_verified?: boolean | null
          proda_response?: Json | null
          quantity?: number | null
          reconciled_at?: string | null
          registration_number?: string | null
          reject_cause?: string | null
          reject_code?: string | null
          reject_group_key?: string | null
          reject_reason?: string | null
          service_booking_id?: string | null
          shift_id?: string | null
          status?: string | null
          submitted_at?: string | null
          support_item_number?: string
          supports_delivered_from?: string | null
          supports_delivered_to?: string | null
          tenant_id?: string
          total?: number | null
          unit_price?: number | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ndis_claims_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_claims_engagement_classification_id_fkey"
            columns: ["engagement_classification_id"]
            isOneToOne: false
            referencedRelation: "engagement_classifications"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_claims_funding_period_id_fkey"
            columns: ["funding_period_id"]
            isOneToOne: false
            referencedRelation: "funding_periods"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_claims_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_claims_service_booking_id_fkey"
            columns: ["service_booking_id"]
            isOneToOne: false
            referencedRelation: "ndis_service_bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_claims_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_claims_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ndis_funding_categories: {
        Row: {
          alert_threshold_pct: number
          allocated_amount: number
          care_plan_id: string
          category_name: string
          created_at: string
          id: string
          spent_amount: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          alert_threshold_pct?: number
          allocated_amount?: number
          care_plan_id: string
          category_name: string
          created_at?: string
          id?: string
          spent_amount?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          alert_threshold_pct?: number
          allocated_amount?: number
          care_plan_id?: string
          category_name?: string
          created_at?: string
          id?: string
          spent_amount?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ndis_funding_categories_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_funding_categories_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ndis_price_guide: {
        Row: {
          created_at: string | null
          effective_from: string | null
          effective_to: string | null
          gst_treatment:
            | Database["public"]["Enums"]["ndis_gst_treatment"]
            | null
          id: string
          price_national: number | null
          price_remote: number | null
          price_very_remote: number | null
          registration_group: string | null
          review_status: string
          source: string | null
          source_document_path: string | null
          support_category:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          support_item_name: string
          support_item_number: string
          tenant_id: string
          unit: string | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          effective_from?: string | null
          effective_to?: string | null
          gst_treatment?:
            | Database["public"]["Enums"]["ndis_gst_treatment"]
            | null
          id?: string
          price_national?: number | null
          price_remote?: number | null
          price_very_remote?: number | null
          registration_group?: string | null
          review_status?: string
          source?: string | null
          source_document_path?: string | null
          support_category?:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          support_item_name: string
          support_item_number: string
          tenant_id: string
          unit?: string | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          effective_from?: string | null
          effective_to?: string | null
          gst_treatment?:
            | Database["public"]["Enums"]["ndis_gst_treatment"]
            | null
          id?: string
          price_national?: number | null
          price_remote?: number | null
          price_very_remote?: number | null
          registration_group?: string | null
          review_status?: string
          source?: string | null
          source_document_path?: string | null
          support_category?:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          support_item_name?: string
          support_item_number?: string
          tenant_id?: string
          unit?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ndis_price_guide_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ndis_service_bookings: {
        Row: {
          allocated_amount: number | null
          allocated_hours: number | null
          care_plan_id: string | null
          client_id: string
          created_at: string | null
          end_date: string
          id: string
          notes: string | null
          provider_id: string | null
          start_date: string
          status: string | null
          support_item_number: string
          tenant_id: string
          updated_at: string | null
          used_amount: number | null
          used_hours: number | null
        }
        Insert: {
          allocated_amount?: number | null
          allocated_hours?: number | null
          care_plan_id?: string | null
          client_id: string
          created_at?: string | null
          end_date: string
          id?: string
          notes?: string | null
          provider_id?: string | null
          start_date: string
          status?: string | null
          support_item_number: string
          tenant_id: string
          updated_at?: string | null
          used_amount?: number | null
          used_hours?: number | null
        }
        Update: {
          allocated_amount?: number | null
          allocated_hours?: number | null
          care_plan_id?: string | null
          client_id?: string
          created_at?: string | null
          end_date?: string
          id?: string
          notes?: string | null
          provider_id?: string | null
          start_date?: string
          status?: string | null
          support_item_number?: string
          tenant_id?: string
          updated_at?: string | null
          used_amount?: number | null
          used_hours?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "ndis_service_bookings_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_service_bookings_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_service_bookings_provider_id_fkey"
            columns: ["provider_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ndis_service_bookings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ndis_support_category_rules: {
        Row: {
          budget_group: string
          category: Database["public"]["Enums"]["ndis_support_category"]
          created_at: string
          is_flexible: boolean
          is_stated_locked: boolean
        }
        Insert: {
          budget_group: string
          category: Database["public"]["Enums"]["ndis_support_category"]
          created_at?: string
          is_flexible: boolean
          is_stated_locked?: boolean
        }
        Update: {
          budget_group?: string
          category?: Database["public"]["Enums"]["ndis_support_category"]
          created_at?: string
          is_flexible?: boolean
          is_stated_locked?: boolean
        }
        Relationships: []
      }
      notes: {
        Row: {
          body: string
          created_at: string
          created_by: string | null
          entity_id: string
          entity_type: string
          id: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          body: string
          created_at?: string
          created_by?: string | null
          entity_id: string
          entity_type: string
          id?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          body?: string
          created_at?: string
          created_by?: string | null
          entity_id?: string
          entity_type?: string
          id?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      notification_preferences: {
        Row: {
          channel: string
          created_at: string
          event_type: string
          id: string
          is_enabled: boolean
          user_id: string
        }
        Insert: {
          channel?: string
          created_at?: string
          event_type: string
          id?: string
          is_enabled?: boolean
          user_id: string
        }
        Update: {
          channel?: string
          created_at?: string
          event_type?: string
          id?: string
          is_enabled?: boolean
          user_id?: string
        }
        Relationships: []
      }
      notification_rules: {
        Row: {
          channel: string
          created_at: string
          event_type: string
          id: string
          is_active: boolean
          recipient_type: string
          tenant_id: string
        }
        Insert: {
          channel?: string
          created_at?: string
          event_type: string
          id?: string
          is_active?: boolean
          recipient_type?: string
          tenant_id: string
        }
        Update: {
          channel?: string
          created_at?: string
          event_type?: string
          id?: string
          is_active?: boolean
          recipient_type?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notification_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          created_at: string
          id: string
          is_read: boolean
          link: string | null
          message: string | null
          tenant_id: string
          title: string
          type: string
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_read?: boolean
          link?: string | null
          message?: string | null
          tenant_id: string
          title: string
          type?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_read?: boolean
          link?: string | null
          message?: string | null
          tenant_id?: string
          title?: string
          type?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ops_exceptions: {
        Row: {
          actions: Json
          cause: string
          created_at: string
          deadline: string | null
          entities: Json
          group_key: string | null
          id: string
          impact: Json
          resolution_action: string | null
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          rule_id: string | null
          rule_version: number | null
          severity: string
          source_id: string
          source_table: string
          status: string
          tenant_id: string
          type: string
          updated_at: string
        }
        Insert: {
          actions?: Json
          cause: string
          created_at?: string
          deadline?: string | null
          entities?: Json
          group_key?: string | null
          id?: string
          impact?: Json
          resolution_action?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          rule_id?: string | null
          rule_version?: number | null
          severity: string
          source_id: string
          source_table: string
          status?: string
          tenant_id: string
          type: string
          updated_at?: string
        }
        Update: {
          actions?: Json
          cause?: string
          created_at?: string
          deadline?: string | null
          entities?: Json
          group_key?: string | null
          id?: string
          impact?: Json
          resolution_action?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          rule_id?: string | null
          rule_version?: number | null
          severity?: string
          source_id?: string
          source_table?: string
          status?: string
          tenant_id?: string
          type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "ops_exceptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      ops_policy_rules: {
        Row: {
          created_at: string
          enabled: boolean
          params: Json
          rule_id: string
          tenant_id: string
          updated_at: string
          updated_by: string | null
          version: number
        }
        Insert: {
          created_at?: string
          enabled?: boolean
          params?: Json
          rule_id: string
          tenant_id: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          created_at?: string
          enabled?: boolean
          params?: Json
          rule_id?: string
          tenant_id?: string
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "ops_policy_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      org_deletion_requests: {
        Row: {
          confirmed: boolean
          created_at: string
          execution_trace_id: string | null
          grace_period_ends: string | null
          id: string
          name_confirmed: boolean
          password_verified: boolean
          requested_by: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          confirmed?: boolean
          created_at?: string
          execution_trace_id?: string | null
          grace_period_ends?: string | null
          id?: string
          name_confirmed?: boolean
          password_verified?: boolean
          requested_by: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          confirmed?: boolean
          created_at?: string
          execution_trace_id?: string | null
          grace_period_ends?: string | null
          id?: string
          name_confirmed?: boolean
          password_verified?: boolean
          requested_by?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "org_deletion_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      participant_engagements: {
        Row: {
          chosen_at: string
          chosen_by: string | null
          ended_at: string | null
          entity_id: string
          id: string
          participant_id: string
          service_kind: string
          status: string
          tenant_id: string
        }
        Insert: {
          chosen_at?: string
          chosen_by?: string | null
          ended_at?: string | null
          entity_id: string
          id?: string
          participant_id: string
          service_kind: string
          status?: string
          tenant_id: string
        }
        Update: {
          chosen_at?: string
          chosen_by?: string | null
          ended_at?: string | null
          entity_id?: string
          id?: string
          participant_id?: string
          service_kind?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "participant_engagements_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
        ]
      }
      partners: {
        Row: {
          city: string | null
          company: string | null
          country: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          email: string | null
          id: string
          is_customer: boolean
          is_demo_data: boolean
          is_vendor: boolean
          name: string
          notes: string | null
          partner_type: Database["public"]["Enums"]["partner_type"]
          phone: string | null
          state: string | null
          street: string | null
          tenant_id: string
          updated_at: string
          vat: string | null
          website: string | null
          zip: string | null
        }
        Insert: {
          city?: string | null
          company?: string | null
          country?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_customer?: boolean
          is_demo_data?: boolean
          is_vendor?: boolean
          name: string
          notes?: string | null
          partner_type?: Database["public"]["Enums"]["partner_type"]
          phone?: string | null
          state?: string | null
          street?: string | null
          tenant_id: string
          updated_at?: string
          vat?: string | null
          website?: string | null
          zip?: string | null
        }
        Update: {
          city?: string | null
          company?: string | null
          country?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_customer?: boolean
          is_demo_data?: boolean
          is_vendor?: boolean
          name?: string
          notes?: string | null
          partner_type?: Database["public"]["Enums"]["partner_type"]
          phone?: string | null
          state?: string | null
          street?: string | null
          tenant_id?: string
          updated_at?: string
          vat?: string | null
          website?: string | null
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "partners_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payments: {
        Row: {
          amount: number
          created_at: string
          external_payment_id: string | null
          id: string
          idempotency_key: string | null
          invoice_id: string
          is_partial: boolean | null
          method: Database["public"]["Enums"]["payment_method"]
          paid_at: string
          reference: string | null
          tenant_id: string
        }
        Insert: {
          amount: number
          created_at?: string
          external_payment_id?: string | null
          id?: string
          idempotency_key?: string | null
          invoice_id: string
          is_partial?: boolean | null
          method?: Database["public"]["Enums"]["payment_method"]
          paid_at?: string
          reference?: string | null
          tenant_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          external_payment_id?: string | null
          id?: string
          idempotency_key?: string | null
          invoice_id?: string
          is_partial?: boolean | null
          method?: Database["public"]["Enums"]["payment_method"]
          paid_at?: string
          reference?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payments_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_bank_sessions: {
        Row: {
          bank_code: string
          bank_name: string
          created_at: string
          created_by: string | null
          display_label: string | null
          id: string
          is_active: boolean
          last_used_at: string | null
          login_username: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          bank_code: string
          bank_name: string
          created_at?: string
          created_by?: string | null
          display_label?: string | null
          id?: string
          is_active?: boolean
          last_used_at?: string | null
          login_username: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          bank_code?: string
          bank_name?: string
          created_at?: string
          created_by?: string | null
          display_label?: string | null
          id?: string
          is_active?: boolean
          last_used_at?: string | null
          login_username?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_bank_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_entries: {
        Row: {
          breakdown_json: Json | null
          created_at: string
          employee_id: string
          gross_pay: number
          hourly_rate: number
          id: string
          is_demo_data: boolean
          leave_hours: number
          net_pay: number
          notes: string | null
          overtime_hours: number
          payroll_run_id: string
          shifts: number
          super_amount: number
          tax_amount: number
          tenant_id: string
          total_hours: number
        }
        Insert: {
          breakdown_json?: Json | null
          created_at?: string
          employee_id: string
          gross_pay?: number
          hourly_rate?: number
          id?: string
          is_demo_data?: boolean
          leave_hours?: number
          net_pay?: number
          notes?: string | null
          overtime_hours?: number
          payroll_run_id: string
          shifts?: number
          super_amount?: number
          tax_amount?: number
          tenant_id: string
          total_hours?: number
        }
        Update: {
          breakdown_json?: Json | null
          created_at?: string
          employee_id?: string
          gross_pay?: number
          hourly_rate?: number
          id?: string
          is_demo_data?: boolean
          leave_hours?: number
          net_pay?: number
          notes?: string | null
          overtime_hours?: number
          payroll_run_id?: string
          shifts?: number
          super_amount?: number
          tax_amount?: number
          tenant_id?: string
          total_hours?: number
        }
        Relationships: [
          {
            foreignKeyName: "payroll_entries_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_entries_payroll_run_id_fkey"
            columns: ["payroll_run_id"]
            isOneToOne: false
            referencedRelation: "payroll_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_payment_batches: {
        Row: {
          bank_session_id: string | null
          batch_reference: string
          batch_type: string
          created_at: string
          id: string
          item_count: number
          notes: string | null
          processed_at: string | null
          processed_by: string | null
          status: string
          tenant_id: string
          total_amount: number
          updated_at: string
        }
        Insert: {
          bank_session_id?: string | null
          batch_reference: string
          batch_type?: string
          created_at?: string
          id?: string
          item_count?: number
          notes?: string | null
          processed_at?: string | null
          processed_by?: string | null
          status?: string
          tenant_id: string
          total_amount?: number
          updated_at?: string
        }
        Update: {
          bank_session_id?: string | null
          batch_reference?: string
          batch_type?: string
          created_at?: string
          id?: string
          item_count?: number
          notes?: string | null
          processed_at?: string | null
          processed_by?: string | null
          status?: string
          tenant_id?: string
          total_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_payment_batches_bank_session_id_fkey"
            columns: ["bank_session_id"]
            isOneToOne: false
            referencedRelation: "payroll_bank_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_payment_batches_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_runs: {
        Row: {
          approved_at: string | null
          approved_by: string | null
          created_at: string
          created_by: string | null
          id: string
          is_demo_data: boolean
          notes: string | null
          period_end: string
          period_start: string
          run_number: string
          status: string
          tenant_id: string
          total_gross: number
          total_net: number
          total_super: number
          total_tax: number
          updated_at: string
        }
        Insert: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          is_demo_data?: boolean
          notes?: string | null
          period_end: string
          period_start: string
          run_number: string
          status?: string
          tenant_id: string
          total_gross?: number
          total_net?: number
          total_super?: number
          total_tax?: number
          updated_at?: string
        }
        Update: {
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          is_demo_data?: boolean
          notes?: string | null
          period_end?: string
          period_start?: string
          run_number?: string
          status?: string
          tenant_id?: string
          total_gross?: number
          total_net?: number
          total_super?: number
          total_tax?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_runs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      payslips: {
        Row: {
          created_at: string
          deductions: number | null
          employee_id: string
          gross_salary: number | null
          id: string
          is_locked: boolean | null
          locked_at: string | null
          net_salary: number | null
          paid_at: string | null
          period_end: string
          period_start: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          deductions?: number | null
          employee_id: string
          gross_salary?: number | null
          id?: string
          is_locked?: boolean | null
          locked_at?: string | null
          net_salary?: number | null
          paid_at?: string | null
          period_end: string
          period_start: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          deductions?: number | null
          employee_id?: string
          gross_salary?: number | null
          id?: string
          is_locked?: boolean | null
          locked_at?: string | null
          net_salary?: number | null
          paid_at?: string | null
          period_end?: string
          period_start?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payslips_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payslips_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      permissions: {
        Row: {
          action: string
          created_at: string
          description: string | null
          id: string
          module: string
        }
        Insert: {
          action: string
          created_at?: string
          description?: string | null
          id?: string
          module: string
        }
        Update: {
          action?: string
          created_at?: string
          description?: string | null
          id?: string
          module?: string
        }
        Relationships: []
      }
      planning_slots: {
        Row: {
          created_at: string
          employee_id: string | null
          end_datetime: string
          id: string
          notes: string | null
          project_id: string | null
          role: string | null
          start_datetime: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          employee_id?: string | null
          end_datetime: string
          id?: string
          notes?: string | null
          project_id?: string | null
          role?: string | null
          start_datetime: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          employee_id?: string | null
          end_datetime?: string
          id?: string
          notes?: string | null
          project_id?: string | null
          role?: string | null
          start_datetime?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "planning_slots_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planning_slots_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "planning_slots_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pm_invoice_intake: {
        Row: {
          created_at: string
          created_by: string | null
          due_date: string | null
          duplicate_of: string | null
          entity_id: string
          extraction: Json | null
          extraction_error: string | null
          extraction_status: string
          file_bucket: string | null
          file_mime: string | null
          file_path: string | null
          file_size_bytes: number | null
          id: string
          invoice_date: string | null
          invoice_id: string | null
          invoice_number: string | null
          matched_provider_id: string | null
          notes: string | null
          participant_id: string | null
          provider_abn: string | null
          provider_name: string | null
          rejected_reason: string | null
          sender_email: string | null
          source: string
          status: string
          subtotal: number | null
          support_item_number: string | null
          tax_amount: number | null
          tenant_id: string
          total: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          due_date?: string | null
          duplicate_of?: string | null
          entity_id: string
          extraction?: Json | null
          extraction_error?: string | null
          extraction_status?: string
          file_bucket?: string | null
          file_mime?: string | null
          file_path?: string | null
          file_size_bytes?: number | null
          id?: string
          invoice_date?: string | null
          invoice_id?: string | null
          invoice_number?: string | null
          matched_provider_id?: string | null
          notes?: string | null
          participant_id?: string | null
          provider_abn?: string | null
          provider_name?: string | null
          rejected_reason?: string | null
          sender_email?: string | null
          source?: string
          status?: string
          subtotal?: number | null
          support_item_number?: string | null
          tax_amount?: number | null
          tenant_id: string
          total?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          due_date?: string | null
          duplicate_of?: string | null
          entity_id?: string
          extraction?: Json | null
          extraction_error?: string | null
          extraction_status?: string
          file_bucket?: string | null
          file_mime?: string | null
          file_path?: string | null
          file_size_bytes?: number | null
          id?: string
          invoice_date?: string | null
          invoice_id?: string | null
          invoice_number?: string | null
          matched_provider_id?: string | null
          notes?: string | null
          participant_id?: string | null
          provider_abn?: string | null
          provider_name?: string | null
          rejected_reason?: string | null
          sender_email?: string | null
          source?: string
          status?: string
          subtotal?: number | null
          support_item_number?: string | null
          tax_amount?: number | null
          tenant_id?: string
          total?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pm_invoice_intake_duplicate_of_fkey"
            columns: ["duplicate_of"]
            isOneToOne: false
            referencedRelation: "pm_invoice_intake"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_invoice_intake_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_invoice_intake_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_invoice_intake_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_invoice_intake_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pm_invoice_reviews: {
        Row: {
          created_at: string
          decided_at: string | null
          decision: string
          entity_id: string | null
          id: string
          invoice_id: string
          participant_id: string | null
          provider_affiliated: boolean
          provider_id: string | null
          reasoning: string | null
          reviewer_id: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          decided_at?: string | null
          decision?: string
          entity_id?: string | null
          id?: string
          invoice_id: string
          participant_id?: string | null
          provider_affiliated?: boolean
          provider_id?: string | null
          reasoning?: string | null
          reviewer_id?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decision?: string
          entity_id?: string | null
          id?: string
          invoice_id?: string
          participant_id?: string | null
          provider_affiliated?: boolean
          provider_id?: string | null
          reasoning?: string | null
          reviewer_id?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pm_invoice_reviews_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_invoice_reviews_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: true
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
        ]
      }
      pm_payment_batch_items: {
        Row: {
          amount: number
          batch_id: string
          cancelled: boolean
          created_at: string
          funding_bucket_id: string | null
          id: string
          invoice_id: string
          invoice_number: string | null
          participant_id: string | null
          provider_abn: string | null
          provider_id: string | null
          provider_name: string | null
          tenant_id: string
        }
        Insert: {
          amount: number
          batch_id: string
          cancelled?: boolean
          created_at?: string
          funding_bucket_id?: string | null
          id?: string
          invoice_id: string
          invoice_number?: string | null
          participant_id?: string | null
          provider_abn?: string | null
          provider_id?: string | null
          provider_name?: string | null
          tenant_id: string
        }
        Update: {
          amount?: number
          batch_id?: string
          cancelled?: boolean
          created_at?: string
          funding_bucket_id?: string | null
          id?: string
          invoice_id?: string
          invoice_number?: string | null
          participant_id?: string | null
          provider_abn?: string | null
          provider_id?: string | null
          provider_name?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pm_payment_batch_items_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "pm_payment_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_payment_batch_items_funding_bucket_id_fkey"
            columns: ["funding_bucket_id"]
            isOneToOne: false
            referencedRelation: "funding_buckets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_payment_batch_items_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_payment_batch_items_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_payment_batch_items_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pm_payment_batches: {
        Row: {
          batch_number: string
          cancelled_at: string | null
          cancelled_reason: string | null
          created_at: string
          created_by: string | null
          entity_id: string
          id: string
          item_count: number
          paid_at: string | null
          paid_by: string | null
          payment_reference: string | null
          status: string
          tenant_id: string
          total_amount: number
          updated_at: string
        }
        Insert: {
          batch_number: string
          cancelled_at?: string | null
          cancelled_reason?: string | null
          created_at?: string
          created_by?: string | null
          entity_id: string
          id?: string
          item_count?: number
          paid_at?: string | null
          paid_by?: string | null
          payment_reference?: string | null
          status?: string
          tenant_id: string
          total_amount?: number
          updated_at?: string
        }
        Update: {
          batch_number?: string
          cancelled_at?: string | null
          cancelled_reason?: string | null
          created_at?: string
          created_by?: string | null
          entity_id?: string
          id?: string
          item_count?: number
          paid_at?: string | null
          paid_by?: string | null
          payment_reference?: string | null
          status?: string
          tenant_id?: string
          total_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "pm_payment_batches_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pm_payment_batches_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      portal_requests: {
        Row: {
          client_id: string | null
          created_at: string
          id: string
          message: string | null
          payload: Json
          request_type: string
          requested_by: string
          requester_role: string
          review_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          tenant_id: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          id?: string
          message?: string | null
          payload?: Json
          request_type: string
          requested_by?: string
          requester_role: string
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          id?: string
          message?: string | null
          payload?: Json
          request_type?: string
          requested_by?: string
          requester_role?: string
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "portal_requests_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "portal_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_order_items: {
        Row: {
          created_at: string
          id: string
          order_id: string
          product_id: string | null
          product_name: string
          quantity: number
          subtotal: number
          unit_price: number
        }
        Insert: {
          created_at?: string
          id?: string
          order_id: string
          product_id?: string | null
          product_name: string
          quantity?: number
          subtotal?: number
          unit_price?: number
        }
        Update: {
          created_at?: string
          id?: string
          order_id?: string
          product_id?: string | null
          product_name?: string
          quantity?: number
          subtotal?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "pos_order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "pos_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_order_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_orders: {
        Row: {
          created_at: string
          id: string
          order_number: string
          partner_id: string | null
          payment_method: string | null
          session_id: string | null
          status: string
          subtotal: number | null
          tax_amount: number | null
          tenant_id: string
          total: number | null
        }
        Insert: {
          created_at?: string
          id?: string
          order_number: string
          partner_id?: string | null
          payment_method?: string | null
          session_id?: string | null
          status?: string
          subtotal?: number | null
          tax_amount?: number | null
          tenant_id: string
          total?: number | null
        }
        Update: {
          created_at?: string
          id?: string
          order_number?: string
          partner_id?: string | null
          payment_method?: string | null
          session_id?: string | null
          status?: string
          subtotal?: number | null
          tax_amount?: number | null
          tenant_id?: string
          total?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "pos_orders_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_orders_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "pos_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "pos_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      pos_sessions: {
        Row: {
          closed_at: string | null
          closed_by: string | null
          closing_balance: number | null
          created_at: string
          id: string
          name: string
          opened_at: string
          opened_by: string | null
          opening_balance: number | null
          status: string
          tenant_id: string
        }
        Insert: {
          closed_at?: string | null
          closed_by?: string | null
          closing_balance?: number | null
          created_at?: string
          id?: string
          name: string
          opened_at?: string
          opened_by?: string | null
          opening_balance?: number | null
          status?: string
          tenant_id: string
        }
        Update: {
          closed_at?: string | null
          closed_by?: string | null
          closing_balance?: number | null
          created_at?: string
          id?: string
          name?: string
          opened_at?: string
          opened_by?: string | null
          opening_balance?: number | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "pos_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      print_jobs: {
        Row: {
          created_at: string | null
          document_id: string | null
          document_title: string | null
          document_type: string
          id: string
          orientation: string | null
          paper_size: string | null
          printer_name: string | null
          status: string | null
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          created_at?: string | null
          document_id?: string | null
          document_title?: string | null
          document_type: string
          id?: string
          orientation?: string | null
          paper_size?: string | null
          printer_name?: string | null
          status?: string | null
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          document_id?: string | null
          document_title?: string | null
          document_type?: string
          id?: string
          orientation?: string | null
          paper_size?: string | null
          printer_name?: string | null
          status?: string | null
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "print_jobs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "print_jobs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      privacy_complaints: {
        Row: {
          acknowledge_due_at: string | null
          acknowledged_at: string | null
          acting_for_individual: boolean
          assigned_to: string | null
          breach_id: string | null
          client_id: string | null
          complainant_email: string | null
          complainant_name: string | null
          complainant_phone: string | null
          created_at: string
          desired_outcome: string | null
          escalated_to_oaic_at: string | null
          id: string
          information_involved: string | null
          is_anonymous: boolean
          oaic_reference: string | null
          occurred_on: string | null
          outcome: string | null
          outcome_notes: string | null
          received_at: string
          reference: string | null
          responded_at: string | null
          response_due_at: string | null
          status: string
          tenant_id: string
          updated_at: string
          what_happened: string
        }
        Insert: {
          acknowledge_due_at?: string | null
          acknowledged_at?: string | null
          acting_for_individual?: boolean
          assigned_to?: string | null
          breach_id?: string | null
          client_id?: string | null
          complainant_email?: string | null
          complainant_name?: string | null
          complainant_phone?: string | null
          created_at?: string
          desired_outcome?: string | null
          escalated_to_oaic_at?: string | null
          id?: string
          information_involved?: string | null
          is_anonymous?: boolean
          oaic_reference?: string | null
          occurred_on?: string | null
          outcome?: string | null
          outcome_notes?: string | null
          received_at?: string
          reference?: string | null
          responded_at?: string | null
          response_due_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          what_happened: string
        }
        Update: {
          acknowledge_due_at?: string | null
          acknowledged_at?: string | null
          acting_for_individual?: boolean
          assigned_to?: string | null
          breach_id?: string | null
          client_id?: string | null
          complainant_email?: string | null
          complainant_name?: string | null
          complainant_phone?: string | null
          created_at?: string
          desired_outcome?: string | null
          escalated_to_oaic_at?: string | null
          id?: string
          information_involved?: string | null
          is_anonymous?: boolean
          oaic_reference?: string | null
          occurred_on?: string | null
          outcome?: string | null
          outcome_notes?: string | null
          received_at?: string
          reference?: string | null
          responded_at?: string | null
          response_due_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          what_happened?: string
        }
        Relationships: [
          {
            foreignKeyName: "pcx_breach_fk"
            columns: ["breach_id"]
            isOneToOne: false
            referencedRelation: "data_breach_assessments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "privacy_complaints_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "privacy_complaints_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      privacy_config: {
        Row: {
          breach_assessment_days: number
          complaint_acknowledge_days: number
          complaint_response_days: number
          created_at: string
          privacy_officer_email: string | null
          privacy_officer_id: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          breach_assessment_days?: number
          complaint_acknowledge_days?: number
          complaint_response_days?: number
          created_at?: string
          privacy_officer_email?: string | null
          privacy_officer_id?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          breach_assessment_days?: number
          complaint_acknowledge_days?: number
          complaint_response_days?: number
          created_at?: string
          privacy_officer_email?: string | null
          privacy_officer_id?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "privacy_config_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      proda_audit_log: {
        Row: {
          acted_by: string | null
          created_at: string
          credential_id: string | null
          details: Json | null
          event_type: string
          id: string
          message: string | null
          proda_error_code: string | null
          tenant_id: string
        }
        Insert: {
          acted_by?: string | null
          created_at?: string
          credential_id?: string | null
          details?: Json | null
          event_type: string
          id?: string
          message?: string | null
          proda_error_code?: string | null
          tenant_id: string
        }
        Update: {
          acted_by?: string | null
          created_at?: string
          credential_id?: string | null
          details?: Json | null
          event_type?: string
          id?: string
          message?: string | null
          proda_error_code?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "proda_audit_log_credential_id_fkey"
            columns: ["credential_id"]
            isOneToOne: false
            referencedRelation: "tenant_proda_credentials"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proda_audit_log_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      proda_claim_queue: {
        Row: {
          claim_reference: string | null
          claim_type: string
          created_at: string
          error_message: string | null
          id: string
          invoice_id: string
          is_demo_data: boolean
          line_items: Json
          ndis_number: string | null
          ndis_number_enc: string | null
          ndis_number_mask: string | null
          response: Json | null
          retry_count: number
          status: string
          submitted_at: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          claim_reference?: string | null
          claim_type: string
          created_at?: string
          error_message?: string | null
          id?: string
          invoice_id: string
          is_demo_data?: boolean
          line_items?: Json
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          response?: Json | null
          retry_count?: number
          status?: string
          submitted_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          claim_reference?: string | null
          claim_type?: string
          created_at?: string
          error_message?: string | null
          id?: string
          invoice_id?: string
          is_demo_data?: boolean
          line_items?: Json
          ndis_number?: string | null
          ndis_number_enc?: string | null
          ndis_number_mask?: string | null
          response?: Json | null
          retry_count?: number
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "proda_claim_queue_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      proda_token_cache: {
        Row: {
          access_token: string
          created_at: string
          credential_id: string
          expires_at: string
          id: string
          service_audience: string
          tenant_id: string
          token_type: string
        }
        Insert: {
          access_token: string
          created_at?: string
          credential_id: string
          expires_at: string
          id?: string
          service_audience: string
          tenant_id: string
          token_type?: string
        }
        Update: {
          access_token?: string
          created_at?: string
          credential_id?: string
          expires_at?: string
          id?: string
          service_audience?: string
          tenant_id?: string
          token_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "proda_token_cache_credential_id_fkey"
            columns: ["credential_id"]
            isOneToOne: false
            referencedRelation: "tenant_proda_credentials"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "proda_token_cache_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      products: {
        Row: {
          category: string | null
          cost: number
          created_at: string
          deleted_at: string | null
          description: string | null
          id: string
          is_active: boolean
          is_demo_data: boolean
          name: string
          price: number
          sku: string | null
          stock_qty: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          category?: string | null
          cost?: number
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_demo_data?: boolean
          name: string
          price?: number
          sku?: string | null
          stock_qty?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          category?: string | null
          cost?: number
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          is_demo_data?: boolean
          name?: string
          price?: number
          sku?: string | null
          stock_qty?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "products_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      profile_change_requests: {
        Row: {
          applied_at: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          effective_at: string | null
          employee_id: string
          field_section: string
          id: string
          requested_by: string
          requested_changes: Json
          review_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          tenant_id: string
        }
        Insert: {
          applied_at?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          effective_at?: string | null
          employee_id: string
          field_section: string
          id?: string
          requested_by: string
          requested_changes: Json
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          applied_at?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          effective_at?: string | null
          employee_id?: string
          field_section?: string
          id?: string
          requested_by?: string
          requested_changes?: Json
          review_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "profile_change_requests_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profile_change_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          basiq_user_id: string | null
          created_at: string
          full_name: string | null
          id: string
          tenant_id: string | null
          updated_at: string
        }
        Insert: {
          avatar_url?: string | null
          basiq_user_id?: string | null
          created_at?: string
          full_name?: string | null
          id: string
          tenant_id?: string | null
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          basiq_user_id?: string | null
          created_at?: string
          full_name?: string | null
          id?: string
          tenant_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "profiles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      projects: {
        Row: {
          budget: number | null
          created_at: string
          created_by: string | null
          deadline: string | null
          deleted_at: string | null
          description: string | null
          id: string
          is_demo_data: boolean
          name: string
          start_date: string | null
          status: Database["public"]["Enums"]["project_status"]
          tenant_id: string
          updated_at: string
        }
        Insert: {
          budget?: number | null
          created_at?: string
          created_by?: string | null
          deadline?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_demo_data?: boolean
          name: string
          start_date?: string | null
          status?: Database["public"]["Enums"]["project_status"]
          tenant_id: string
          updated_at?: string
        }
        Update: {
          budget?: number | null
          created_at?: string
          created_by?: string | null
          deadline?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_demo_data?: boolean
          name?: string
          start_date?: string | null
          status?: Database["public"]["Enums"]["project_status"]
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "projects_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      provider_register: {
        Row: {
          abn: string | null
          effective_from: string | null
          effective_to: string | null
          id: string
          imported_at: string
          legal_name: string | null
          program: string
          registration_number: string
          registration_number_norm: string | null
          source: string
          source_version: string | null
          state: string | null
          status: string
        }
        Insert: {
          abn?: string | null
          effective_from?: string | null
          effective_to?: string | null
          id?: string
          imported_at?: string
          legal_name?: string | null
          program: string
          registration_number: string
          registration_number_norm?: string | null
          source: string
          source_version?: string | null
          state?: string | null
          status?: string
        }
        Update: {
          abn?: string | null
          effective_from?: string | null
          effective_to?: string | null
          id?: string
          imported_at?: string
          legal_name?: string | null
          program?: string
          registration_number?: string
          registration_number_norm?: string | null
          source?: string
          source_version?: string | null
          state?: string | null
          status?: string
        }
        Relationships: []
      }
      provider_register_sources: {
        Row: {
          created_at: string
          format: string
          id: string
          is_active: boolean
          last_error: string | null
          last_rows: number | null
          last_run_at: string | null
          last_status: string | null
          notes: string | null
          program: string
          source_label: string
          updated_at: string
          url: string
        }
        Insert: {
          created_at?: string
          format?: string
          id?: string
          is_active?: boolean
          last_error?: string | null
          last_rows?: number | null
          last_run_at?: string | null
          last_status?: string | null
          notes?: string | null
          program: string
          source_label: string
          updated_at?: string
          url?: string
        }
        Update: {
          created_at?: string
          format?: string
          id?: string
          is_active?: boolean
          last_error?: string | null
          last_rows?: number | null
          last_run_at?: string | null
          last_status?: string | null
          notes?: string | null
          program?: string
          source_label?: string
          updated_at?: string
          url?: string
        }
        Relationships: []
      }
      provider_remittances: {
        Row: {
          client_id: string | null
          created_at: string
          created_by: string | null
          fee_tier: string | null
          funder_paid_at: string | null
          gross_amount: number
          held_reason: string | null
          id: string
          invoice_id: string | null
          paid_at: string | null
          payable_after: string | null
          platform_fee_amount: number
          platform_fee_pct: number
          provider_id: string
          remittance_amount: number
          shift_id: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          fee_tier?: string | null
          funder_paid_at?: string | null
          gross_amount: number
          held_reason?: string | null
          id?: string
          invoice_id?: string | null
          paid_at?: string | null
          payable_after?: string | null
          platform_fee_amount: number
          platform_fee_pct?: number
          provider_id: string
          remittance_amount: number
          shift_id?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          fee_tier?: string | null
          funder_paid_at?: string | null
          gross_amount?: number
          held_reason?: string | null
          id?: string
          invoice_id?: string | null
          paid_at?: string | null
          payable_after?: string | null
          platform_fee_amount?: number
          platform_fee_pct?: number
          provider_id?: string
          remittance_amount?: number
          shift_id?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "provider_remittances_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
        ]
      }
      public_holidays: {
        Row: {
          created_at: string
          holiday_date: string
          id: string
          jurisdiction: string
          name: string
          source: string
        }
        Insert: {
          created_at?: string
          holiday_date: string
          id?: string
          jurisdiction: string
          name: string
          source?: string
        }
        Update: {
          created_at?: string
          holiday_date?: string
          id?: string
          jurisdiction?: string
          name?: string
          source?: string
        }
        Relationships: []
      }
      purchase_order_items: {
        Row: {
          created_at: string
          description: string | null
          id: string
          order_id: string
          product_id: string | null
          quantity: number
          subtotal: number
          unit_price: number
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          order_id: string
          product_id?: string | null
          quantity?: number
          subtotal?: number
          unit_price?: number
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          order_id?: string
          product_id?: string | null
          quantity?: number
          subtotal?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "purchase_order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "purchase_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_order_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      purchase_orders: {
        Row: {
          created_at: string
          created_by: string | null
          deleted_at: string | null
          expected_date: string | null
          id: string
          notes: string | null
          order_date: string
          order_number: string
          partner_id: string | null
          status: Database["public"]["Enums"]["purchase_status"]
          tenant_id: string
          total: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          expected_date?: string | null
          id?: string
          notes?: string | null
          order_date?: string
          order_number: string
          partner_id?: string | null
          status?: Database["public"]["Enums"]["purchase_status"]
          tenant_id: string
          total?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          expected_date?: string | null
          id?: string
          notes?: string | null
          order_date?: string
          order_number?: string
          partner_id?: string | null
          status?: Database["public"]["Enums"]["purchase_status"]
          tenant_id?: string
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "purchase_orders_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "purchase_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      qfr_report_events: {
        Row: {
          created_at: string
          created_by: string | null
          detail: Json | null
          event_type: string | null
          from_status: string | null
          id: string
          report_id: string | null
          tenant_id: string
          to_status: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string | null
          from_status?: string | null
          id?: string
          report_id?: string | null
          tenant_id: string
          to_status?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          detail?: Json | null
          event_type?: string | null
          from_status?: string | null
          id?: string
          report_id?: string | null
          tenant_id?: string
          to_status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "qfr_report_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      qfr_reports: {
        Row: {
          created_at: string
          created_by: string | null
          data: Json | null
          en_hours: number | null
          id: string
          notes: string | null
          pcw_hours: number | null
          period_end: string
          period_start: string
          quarter_label: string
          rn_hours: number | null
          status: string
          submitted_at: string | null
          tenant_id: string
          total_expenses: number | null
          total_labour_cost: number | null
          total_revenue: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          data?: Json | null
          en_hours?: number | null
          id?: string
          notes?: string | null
          pcw_hours?: number | null
          period_end: string
          period_start: string
          quarter_label: string
          rn_hours?: number | null
          status?: string
          submitted_at?: string | null
          tenant_id: string
          total_expenses?: number | null
          total_labour_cost?: number | null
          total_revenue?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          data?: Json | null
          en_hours?: number | null
          id?: string
          notes?: string | null
          pcw_hours?: number | null
          period_end?: string
          period_start?: string
          quarter_label?: string
          rn_hours?: number | null
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          total_expenses?: number | null
          total_labour_cost?: number | null
          total_revenue?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "qfr_reports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      qualification_type_segments: {
        Row: {
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
          segment: string
        }
        Insert: {
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
          segment: string
        }
        Update: {
          qualification_type?: Database["public"]["Enums"]["qualification_type_enum"]
          segment?: string
        }
        Relationships: []
      }
      quality_alerts: {
        Row: {
          assigned_to: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          product_id: string | null
          resolved_at: string | null
          severity: string
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          product_id?: string | null
          resolved_at?: string | null
          severity?: string
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          product_id?: string | null
          resolved_at?: string | null
          severity?: string
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quality_alerts_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quality_alerts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      quality_checks: {
        Row: {
          check_type: string
          checked_at: string | null
          checked_by: string | null
          created_at: string
          id: string
          notes: string | null
          product_id: string | null
          result: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          check_type?: string
          checked_at?: string | null
          checked_by?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          product_id?: string | null
          result?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          check_type?: string
          checked_at?: string | null
          checked_by?: string | null
          created_at?: string
          id?: string
          notes?: string | null
          product_id?: string | null
          result?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "quality_checks_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "quality_checks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_counters: {
        Row: {
          count: number
          key: string
          tenant_id: string
          window_start: string
        }
        Insert: {
          count?: number
          key: string
          tenant_id: string
          window_start?: string
        }
        Update: {
          count?: number
          key?: string
          tenant_id?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "rate_limit_counters_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_limit_log: {
        Row: {
          endpoint: string
          hit_at: string
          id: string
          identifier: string
        }
        Insert: {
          endpoint: string
          hit_at?: string
          id?: string
          identifier: string
        }
        Update: {
          endpoint?: string
          hit_at?: string
          id?: string
          identifier?: string
        }
        Relationships: []
      }
      rate_update_check_log: {
        Row: {
          checked_at: string
          detail: Json | null
          detected_version: string | null
          id: number
          outcome: string
          source: string
          tenant_id: string | null
        }
        Insert: {
          checked_at?: string
          detail?: Json | null
          detected_version?: string | null
          id?: number
          outcome: string
          source: string
          tenant_id?: string | null
        }
        Update: {
          checked_at?: string
          detail?: Json | null
          detected_version?: string | null
          id?: number
          outcome?: string
          source?: string
          tenant_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "rate_update_check_log_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      rate_update_subscriptions: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          last_checked_at: string | null
          last_imported_at: string | null
          last_known_version: string | null
          source: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          last_checked_at?: string | null
          last_imported_at?: string | null
          last_known_version?: string | null
          source: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          last_checked_at?: string | null
          last_imported_at?: string | null
          last_known_version?: string | null
          source?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "rate_update_subscriptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      reconciliations: {
        Row: {
          bank_transaction_id: string
          created_at: string
          created_by: string | null
          id: string
          linked_invoice_id: string | null
          linked_payment_id: string | null
          match_confidence_score: number
          match_rule: string | null
          matched_by: string
          tenant_id: string
        }
        Insert: {
          bank_transaction_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          linked_invoice_id?: string | null
          linked_payment_id?: string | null
          match_confidence_score?: number
          match_rule?: string | null
          matched_by?: string
          tenant_id: string
        }
        Update: {
          bank_transaction_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          linked_invoice_id?: string | null
          linked_payment_id?: string | null
          match_confidence_score?: number
          match_rule?: string | null
          matched_by?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reconciliations_bank_transaction_id_fkey"
            columns: ["bank_transaction_id"]
            isOneToOne: false
            referencedRelation: "bank_transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconciliations_linked_invoice_id_fkey"
            columns: ["linked_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconciliations_linked_payment_id_fkey"
            columns: ["linked_payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reconciliations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      record_messages: {
        Row: {
          author_id: string | null
          body: string
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          tenant_id: string
        }
        Insert: {
          author_id?: string | null
          body: string
          created_at?: string
          entity_id: string
          entity_type: string
          id?: string
          tenant_id: string
        }
        Update: {
          author_id?: string | null
          body?: string
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "record_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      referrals: {
        Row: {
          bonus_amount: number | null
          candidate_email: string | null
          candidate_name: string
          candidate_phone: string | null
          client_id: string | null
          created_at: string
          funding_type: string | null
          id: string
          is_demo_data: boolean
          job_position_id: string | null
          ndis_number: string | null
          notes: string | null
          pipeline_stage: string | null
          presenting_needs: string | null
          referral_type: string
          referred_by: string | null
          requested_start_date: string | null
          sla_due_at: string | null
          status: string
          tenant_id: string
          updated_at: string
          urgency: string | null
        }
        Insert: {
          bonus_amount?: number | null
          candidate_email?: string | null
          candidate_name: string
          candidate_phone?: string | null
          client_id?: string | null
          created_at?: string
          funding_type?: string | null
          id?: string
          is_demo_data?: boolean
          job_position_id?: string | null
          ndis_number?: string | null
          notes?: string | null
          pipeline_stage?: string | null
          presenting_needs?: string | null
          referral_type?: string
          referred_by?: string | null
          requested_start_date?: string | null
          sla_due_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          urgency?: string | null
        }
        Update: {
          bonus_amount?: number | null
          candidate_email?: string | null
          candidate_name?: string
          candidate_phone?: string | null
          client_id?: string | null
          created_at?: string
          funding_type?: string | null
          id?: string
          is_demo_data?: boolean
          job_position_id?: string | null
          ndis_number?: string | null
          notes?: string | null
          pipeline_stage?: string | null
          presenting_needs?: string | null
          referral_type?: string
          referred_by?: string | null
          requested_start_date?: string | null
          sla_due_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          urgency?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "referrals_job_position_id_fkey"
            columns: ["job_position_id"]
            isOneToOne: false
            referencedRelation: "job_positions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_referred_by_fkey"
            columns: ["referred_by"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      regulator_rules: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          label: string
          notify_within_unit: string
          notify_within_value: number
          priority: number
          program: string
          regulator: string
          scheme: string | null
          source: string | null
          verified_at: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          label: string
          notify_within_unit: string
          notify_within_value: number
          priority: number
          program: string
          regulator: string
          scheme?: string | null
          source?: string | null
          verified_at?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          label?: string
          notify_within_unit?: string
          notify_within_value?: number
          priority?: number
          program?: string
          regulator?: string
          scheme?: string | null
          source?: string | null
          verified_at?: string | null
        }
        Relationships: []
      }
      regulatory_escalation_log: {
        Row: {
          created_at: string
          id: string
          notification_id: string
          tenant_id: string
          threshold: string
        }
        Insert: {
          created_at?: string
          id?: string
          notification_id: string
          tenant_id: string
          threshold: string
        }
        Update: {
          created_at?: string
          id?: string
          notification_id?: string
          tenant_id?: string
          threshold?: string
        }
        Relationships: []
      }
      regulatory_notifications: {
        Row: {
          client_id: string | null
          created_at: string
          due_at: string
          id: string
          incident_id: string
          kind: string
          notes: string | null
          notify_within: string | null
          payload: Json
          priority: number
          program: string
          reference_number: string | null
          regulator: string
          scheme: string | null
          status: string
          submitted_at: string | null
          submitted_by: string | null
          tenant_id: string
          triage_note: string | null
          updated_at: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          due_at: string
          id?: string
          incident_id: string
          kind?: string
          notes?: string | null
          notify_within?: string | null
          payload?: Json
          priority: number
          program: string
          reference_number?: string | null
          regulator: string
          scheme?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          tenant_id: string
          triage_note?: string | null
          updated_at?: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          due_at?: string
          id?: string
          incident_id?: string
          kind?: string
          notes?: string | null
          notify_within?: string | null
          payload?: Json
          priority?: number
          program?: string
          reference_number?: string | null
          regulator?: string
          scheme?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          tenant_id?: string
          triage_note?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "regulatory_notifications_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "regulatory_notifications_incident_id_fkey"
            columns: ["incident_id"]
            isOneToOne: false
            referencedRelation: "incidents"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "regulatory_notifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      reimbursements: {
        Row: {
          claimable_amount_cents: number
          created_at: string
          created_by: string | null
          evidence_ref: string | null
          id: string
          participant_id: string | null
          payment_date: string | null
          plan_id: string | null
          reason: string | null
          receipt_number: string | null
          status: string
          submission_id: string | null
          submitted_by_email: string | null
          submitted_by_name: string | null
          support_category:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          claimable_amount_cents: number
          created_at?: string
          created_by?: string | null
          evidence_ref?: string | null
          id?: string
          participant_id?: string | null
          payment_date?: string | null
          plan_id?: string | null
          reason?: string | null
          receipt_number?: string | null
          status?: string
          submission_id?: string | null
          submitted_by_email?: string | null
          submitted_by_name?: string | null
          support_category?:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          claimable_amount_cents?: number
          created_at?: string
          created_by?: string | null
          evidence_ref?: string | null
          id?: string
          participant_id?: string | null
          payment_date?: string | null
          plan_id?: string | null
          reason?: string | null
          receipt_number?: string | null
          status?: string
          submission_id?: string | null
          submitted_by_email?: string | null
          submitted_by_name?: string | null
          support_category?:
            | Database["public"]["Enums"]["ndis_support_category"]
            | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reimbursements_participant_id_fkey"
            columns: ["participant_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reimbursements_plan_id_fkey"
            columns: ["plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reimbursements_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "form_submissions"
            referencedColumns: ["id"]
          },
        ]
      }
      rental_orders: {
        Row: {
          created_at: string
          created_by: string | null
          daily_rate: number | null
          end_date: string | null
          id: string
          notes: string | null
          order_number: string
          partner_id: string | null
          product_id: string | null
          returned_at: string | null
          start_date: string
          status: string
          tenant_id: string
          total: number | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          daily_rate?: number | null
          end_date?: string | null
          id?: string
          notes?: string | null
          order_number: string
          partner_id?: string | null
          product_id?: string | null
          returned_at?: string | null
          start_date?: string
          status?: string
          tenant_id: string
          total?: number | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          daily_rate?: number | null
          end_date?: string | null
          id?: string
          notes?: string | null
          order_number?: string
          partner_id?: string | null
          product_id?: string | null
          returned_at?: string | null
          start_date?: string
          status?: string
          tenant_id?: string
          total?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "rental_orders_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rental_orders_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "rental_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      reorder_rules: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          last_triggered_at: string | null
          min_qty: number
          product_id: string
          reorder_qty: number
          tenant_id: string
          updated_at: string
          vendor_id: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          last_triggered_at?: string | null
          min_qty?: number
          product_id: string
          reorder_qty?: number
          tenant_id: string
          updated_at?: string
          vendor_id?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          last_triggered_at?: string | null
          min_qty?: number
          product_id?: string
          reorder_qty?: number
          tenant_id?: string
          updated_at?: string
          vendor_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reorder_rules_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reorder_rules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reorder_rules_vendor_id_fkey"
            columns: ["vendor_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
        ]
      }
      repair_orders: {
        Row: {
          assigned_to: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          order_number: string
          partner_id: string | null
          priority: string
          product_id: string | null
          quotation_amount: number | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          order_number: string
          partner_id?: string | null
          priority?: string
          product_id?: string | null
          quotation_amount?: number | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          order_number?: string
          partner_id?: string | null
          priority?: string
          product_id?: string | null
          quotation_amount?: number | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "repair_orders_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "repair_orders_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "repair_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      report_definitions: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          name: string
          query_config: Json
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name: string
          query_config?: Json
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name?: string
          query_config?: Json
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "report_definitions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      report_schedules: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          frequency: string
          id: string
          last_run_at: string | null
          next_run_at: string
          recipients: string[]
          report_definition_id: string
          tenant_id: string
        }
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          frequency: string
          id?: string
          last_run_at?: string | null
          next_run_at?: string
          recipients: string[]
          report_definition_id: string
          tenant_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          frequency?: string
          id?: string
          last_run_at?: string | null
          next_run_at?: string
          recipients?: string[]
          report_definition_id?: string
          tenant_id?: string
        }
        Relationships: []
      }
      resident_details: {
        Row: {
          acat_date: string | null
          admission_date: string | null
          an_acc_classification: number | null
          client_id: string
          created_at: string
          id: string
          notes: string | null
          room: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          acat_date?: string | null
          admission_date?: string | null
          an_acc_classification?: number | null
          client_id: string
          created_at?: string
          id?: string
          notes?: string | null
          room?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          acat_date?: string | null
          admission_date?: string | null
          an_acc_classification?: number | null
          client_id?: string
          created_at?: string
          id?: string
          notes?: string | null
          room?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "resident_details_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: true
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "resident_details_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_tables: {
        Row: {
          created_at: string
          current_order_id: string | null
          floor: string | null
          id: string
          name: string
          seats: number | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          current_order_id?: string | null
          floor?: string | null
          id?: string
          name: string
          seats?: number | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          current_order_id?: string | null
          floor?: string | null
          id?: string
          name?: string
          seats?: number | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_tables_current_order_id_fkey"
            columns: ["current_order_id"]
            isOneToOne: false
            referencedRelation: "pos_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "restaurant_tables_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      restrictive_practice_authorisations: {
        Row: {
          authoriser: string | null
          bsp_id: string | null
          bsp_reference: string | null
          client_id: string | null
          created_at: string
          created_by: string | null
          description: string
          frequency: string | null
          id: string
          practice_type: string
          review_date: string | null
          risk_level: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          authoriser?: string | null
          bsp_id?: string | null
          bsp_reference?: string | null
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          description: string
          frequency?: string | null
          id?: string
          practice_type: string
          review_date?: string | null
          risk_level?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          authoriser?: string | null
          bsp_id?: string | null
          bsp_reference?: string | null
          client_id?: string | null
          created_at?: string
          created_by?: string | null
          description?: string
          frequency?: string | null
          id?: string
          practice_type?: string
          review_date?: string | null
          risk_level?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restrictive_practice_authorisations_bsp_id_fkey"
            columns: ["bsp_id"]
            isOneToOne: false
            referencedRelation: "behaviour_support_plans"
            referencedColumns: ["id"]
          },
        ]
      }
      restrictive_practice_uses: {
        Row: {
          authorisation_id: string | null
          client_id: string | null
          created_at: string
          details: string | null
          duration_minutes: number | null
          id: string
          logged_by: string | null
          practice_type: string
          tenant_id: string
          used_at: string
        }
        Insert: {
          authorisation_id?: string | null
          client_id?: string | null
          created_at?: string
          details?: string | null
          duration_minutes?: number | null
          id?: string
          logged_by?: string | null
          practice_type: string
          tenant_id: string
          used_at?: string
        }
        Update: {
          authorisation_id?: string | null
          client_id?: string | null
          created_at?: string
          details?: string | null
          duration_minutes?: number | null
          id?: string
          logged_by?: string | null
          practice_type?: string
          tenant_id?: string
          used_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "restrictive_practice_uses_authorisation_id_fkey"
            columns: ["authorisation_id"]
            isOneToOne: false
            referencedRelation: "restrictive_practice_authorisations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "restrictive_practice_uses_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "restrictive_practice_uses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      retention_policies: {
        Row: {
          description: string
          retention_class: string
          years: number
        }
        Insert: {
          description: string
          retention_class: string
          years: number
        }
        Update: {
          description?: string
          retention_class?: string
          years?: number
        }
        Relationships: []
      }
      rn_coverage_exemptions: {
        Row: {
          approved_by: string | null
          created_at: string
          effective_from: string
          effective_to: string | null
          id: string
          reason: string
          tenant_id: string
        }
        Insert: {
          approved_by?: string | null
          created_at?: string
          effective_from: string
          effective_to?: string | null
          id?: string
          reason: string
          tenant_id: string
        }
        Update: {
          approved_by?: string | null
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          reason?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "rn_coverage_exemptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      role_permissions: {
        Row: {
          created_at: string
          id: string
          permission_id: string
          role: Database["public"]["Enums"]["app_role"]
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          permission_id: string
          role: Database["public"]["Enums"]["app_role"]
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          permission_id?: string
          role?: Database["public"]["Enums"]["app_role"]
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_permissions_permission_id_fkey"
            columns: ["permission_id"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_permissions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      roster_fill_log: {
        Row: {
          created_at: string
          id: string
          shift_id: string
          suggested_on: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          shift_id: string
          suggested_on: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          shift_id?: string
          suggested_on?: string
          tenant_id?: string
        }
        Relationships: []
      }
      roster_template_shifts: {
        Row: {
          client_id: string | null
          created_at: string | null
          day_of_week: number
          employee_id: string | null
          end_time: string
          id: string
          start_time: string
          template_id: string
          tenant_id: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string | null
          day_of_week: number
          employee_id?: string | null
          end_time: string
          id?: string
          start_time: string
          template_id: string
          tenant_id: string
        }
        Update: {
          client_id?: string | null
          created_at?: string | null
          day_of_week?: number
          employee_id?: string | null
          end_time?: string
          id?: string
          start_time?: string
          template_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "roster_template_shifts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_template_shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_template_shifts_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "roster_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roster_template_shifts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      roster_templates: {
        Row: {
          created_at: string | null
          created_by: string | null
          id: string
          is_active: boolean | null
          name: string
          recurrence_pattern: string
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          id?: string
          is_active?: boolean | null
          name: string
          recurrence_pattern?: string
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          id?: string
          is_active?: boolean | null
          name?: string
          recurrence_pattern?: string
          tenant_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "roster_templates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      rp_monthly_reports: {
        Row: {
          created_at: string
          due_at: string
          id: string
          nil_use: boolean
          notes: string | null
          period_month: string
          reference_number: string | null
          status: string
          submitted_at: string | null
          submitted_by: string | null
          tenant_id: string
          updated_at: string
          use_count: number
        }
        Insert: {
          created_at?: string
          due_at: string
          id?: string
          nil_use?: boolean
          notes?: string | null
          period_month: string
          reference_number?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          tenant_id: string
          updated_at?: string
          use_count?: number
        }
        Update: {
          created_at?: string
          due_at?: string
          id?: string
          nil_use?: boolean
          notes?: string | null
          period_month?: string
          reference_number?: string | null
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          tenant_id?: string
          updated_at?: string
          use_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "rp_monthly_reports_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sah_classification_budgets: {
        Row: {
          care_management_pct: number
          classification: number
          created_at: string
          effective_from: string
          quarterly_budget: number
          source: string | null
          verified_at: string | null
          verified_source: string | null
        }
        Insert: {
          care_management_pct?: number
          classification: number
          created_at?: string
          effective_from: string
          quarterly_budget: number
          source?: string | null
          verified_at?: string | null
          verified_source?: string | null
        }
        Update: {
          care_management_pct?: number
          classification?: number
          created_at?: string
          effective_from?: string
          quarterly_budget?: number
          source?: string | null
          verified_at?: string | null
          verified_source?: string | null
        }
        Relationships: []
      }
      sah_contribution_rates: {
        Row: {
          contribution_percent: number
          created_at: string
          effective_from: string
          effective_to: string | null
          id: string
          is_active: boolean
          means_test_class: string
          service_category: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          contribution_percent?: number
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          is_active?: boolean
          means_test_class: string
          service_category: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          contribution_percent?: number
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          is_active?: boolean
          means_test_class?: string
          service_category?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sah_contribution_rates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sah_price_guide: {
        Row: {
          created_at: string
          effective_from: string
          effective_to: string | null
          id: string
          is_active: boolean
          price_cap: number
          review_status: string
          service_category: string
          service_code: string
          service_name: string
          source: string | null
          source_document_path: string | null
          tenant_id: string
          unit: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          is_active?: boolean
          price_cap?: number
          review_status?: string
          service_category: string
          service_code: string
          service_name: string
          source?: string | null
          source_document_path?: string | null
          tenant_id: string
          unit?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          effective_from?: string
          effective_to?: string | null
          id?: string
          is_active?: boolean
          price_cap?: number
          review_status?: string
          service_category?: string
          service_code?: string
          service_name?: string
          source?: string | null
          source_document_path?: string | null
          tenant_id?: string
          unit?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sah_price_guide_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_order_items: {
        Row: {
          created_at: string
          description: string | null
          id: string
          order_id: string
          product_id: string | null
          quantity: number
          subtotal: number
          unit_price: number
        }
        Insert: {
          created_at?: string
          description?: string | null
          id?: string
          order_id: string
          product_id?: string | null
          quantity?: number
          subtotal?: number
          unit_price?: number
        }
        Update: {
          created_at?: string
          description?: string | null
          id?: string
          order_id?: string
          product_id?: string | null
          quantity?: number
          subtotal?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "sales_order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "sales_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_order_items_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_orders: {
        Row: {
          contact_id: string | null
          created_at: string
          created_by: string | null
          deal_id: string | null
          deleted_at: string | null
          id: string
          invoice_id: string | null
          notes: string | null
          order_date: string
          order_number: string
          partner_id: string | null
          status: Database["public"]["Enums"]["order_status"]
          tenant_id: string
          total: number
          updated_at: string
        }
        Insert: {
          contact_id?: string | null
          created_at?: string
          created_by?: string | null
          deal_id?: string | null
          deleted_at?: string | null
          id?: string
          invoice_id?: string | null
          notes?: string | null
          order_date?: string
          order_number: string
          partner_id?: string | null
          status?: Database["public"]["Enums"]["order_status"]
          tenant_id: string
          total?: number
          updated_at?: string
        }
        Update: {
          contact_id?: string | null
          created_at?: string
          created_by?: string | null
          deal_id?: string | null
          deleted_at?: string | null
          id?: string
          invoice_id?: string | null
          notes?: string | null
          order_date?: string
          order_number?: string
          partner_id?: string | null
          status?: Database["public"]["Enums"]["order_status"]
          tenant_id?: string
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_orders_contact_id_fkey"
            columns: ["contact_id"]
            isOneToOne: false
            referencedRelation: "crm_contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_orders_deal_id_fkey"
            columns: ["deal_id"]
            isOneToOne: false
            referencedRelation: "crm_deals"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_orders_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_orders_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_orders_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      saved_dashboards: {
        Row: {
          config: Json
          created_at: string
          created_by: string | null
          id: string
          name: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          config?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          config?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "saved_dashboards_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sc_recommendations: {
        Row: {
          affiliated_options_count: number
          ai_quality_notes: string | null
          ai_quality_score: number | null
          ai_quality_verdict: string | null
          ai_scored_at: string | null
          audit_finding: string | null
          audit_note: string | null
          audit_reviewed_at: string | null
          audit_reviewed_by: string | null
          coordinator_id: string
          created_at: string
          disclosure_shown: boolean
          disclosure_shown_at: string | null
          entity_id: string | null
          excluded_options_note: string | null
          id: string
          options: Json
          options_reasoning: string
          participant_id: string
          participant_selected_at: string | null
          participant_selected_provider_id: string | null
          participant_selection_method: string | null
          sampled_for_audit: boolean
          service_category: string | null
          service_type: string
          tenant_id: string
        }
        Insert: {
          affiliated_options_count?: number
          ai_quality_notes?: string | null
          ai_quality_score?: number | null
          ai_quality_verdict?: string | null
          ai_scored_at?: string | null
          audit_finding?: string | null
          audit_note?: string | null
          audit_reviewed_at?: string | null
          audit_reviewed_by?: string | null
          coordinator_id: string
          created_at?: string
          disclosure_shown?: boolean
          disclosure_shown_at?: string | null
          entity_id?: string | null
          excluded_options_note?: string | null
          id?: string
          options: Json
          options_reasoning: string
          participant_id: string
          participant_selected_at?: string | null
          participant_selected_provider_id?: string | null
          participant_selection_method?: string | null
          sampled_for_audit?: boolean
          service_category?: string | null
          service_type: string
          tenant_id: string
        }
        Update: {
          affiliated_options_count?: number
          ai_quality_notes?: string | null
          ai_quality_score?: number | null
          ai_quality_verdict?: string | null
          ai_scored_at?: string | null
          audit_finding?: string | null
          audit_note?: string | null
          audit_reviewed_at?: string | null
          audit_reviewed_by?: string | null
          coordinator_id?: string
          created_at?: string
          disclosure_shown?: boolean
          disclosure_shown_at?: string | null
          entity_id?: string | null
          excluded_options_note?: string | null
          id?: string
          options?: Json
          options_reasoning?: string
          participant_id?: string
          participant_selected_at?: string | null
          participant_selected_provider_id?: string | null
          participant_selection_method?: string | null
          sampled_for_audit?: boolean
          service_category?: string | null
          service_type?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sc_recommendations_entity_id_fkey"
            columns: ["entity_id"]
            isOneToOne: false
            referencedRelation: "business_entities"
            referencedColumns: ["id"]
          },
        ]
      }
      schads_pay_rates: {
        Row: {
          base_hourly_rate: number
          broken_shift_allowance: number
          broken_shift_allowance_2br: number | null
          classification_level: number
          created_at: string
          description: string
          effective_from: string
          effective_to: string | null
          employment_type: string
          evening_loading: number
          id: string
          is_active: boolean
          night_loading: number
          overtime_after_2h_multiplier: number
          overtime_first_2h_multiplier: number
          pay_point: number
          public_holiday_multiplier: number
          saturday_multiplier: number
          sleepover_allowance: number
          source: string
          stream: string
          sunday_multiplier: number
          superseded_at: string | null
          tenant_id: string
          updated_at: string
          verified_at: string | null
          verified_source: string | null
        }
        Insert: {
          base_hourly_rate: number
          broken_shift_allowance?: number
          broken_shift_allowance_2br?: number | null
          classification_level: number
          created_at?: string
          description: string
          effective_from?: string
          effective_to?: string | null
          employment_type: string
          evening_loading?: number
          id?: string
          is_active?: boolean
          night_loading?: number
          overtime_after_2h_multiplier?: number
          overtime_first_2h_multiplier?: number
          pay_point?: number
          public_holiday_multiplier?: number
          saturday_multiplier?: number
          sleepover_allowance?: number
          source?: string
          stream: string
          sunday_multiplier?: number
          superseded_at?: string | null
          tenant_id: string
          updated_at?: string
          verified_at?: string | null
          verified_source?: string | null
        }
        Update: {
          base_hourly_rate?: number
          broken_shift_allowance?: number
          broken_shift_allowance_2br?: number | null
          classification_level?: number
          created_at?: string
          description?: string
          effective_from?: string
          effective_to?: string | null
          employment_type?: string
          evening_loading?: number
          id?: string
          is_active?: boolean
          night_loading?: number
          overtime_after_2h_multiplier?: number
          overtime_first_2h_multiplier?: number
          pay_point?: number
          public_holiday_multiplier?: number
          saturday_multiplier?: number
          sleepover_allowance?: number
          source?: string
          stream?: string
          sunday_multiplier?: number
          superseded_at?: string | null
          tenant_id?: string
          updated_at?: string
          verified_at?: string | null
          verified_source?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "schads_pay_rates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      schads_worker_mapping: {
        Row: {
          basis: string | null
          classification_level: number | null
          confirmed_at: string | null
          confirmed_by: string | null
          created_at: string
          employee_id: string
          employment_type: string | null
          id: string
          pay_point: number
          status: string
          stream: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          basis?: string | null
          classification_level?: number | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          employee_id: string
          employment_type?: string | null
          id?: string
          pay_point?: number
          status?: string
          stream?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          basis?: string | null
          classification_level?: number | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          employee_id?: string
          employment_type?: string | null
          id?: string
          pay_point?: number
          status?: string
          stream?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "schads_worker_mapping_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: true
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "schads_worker_mapping_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      scheduled_jobs: {
        Row: {
          created_at: string
          executed_at: string | null
          id: string
          job_type: string
          payload: Json | null
          result: Json | null
          scheduled_at: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          executed_at?: string | null
          id?: string
          job_type: string
          payload?: Json | null
          result?: Json | null
          scheduled_at?: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          executed_at?: string | null
          id?: string
          job_type?: string
          payload?: Json | null
          result?: Json | null
          scheduled_at?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "scheduled_jobs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      screening_record_events: {
        Row: {
          check_number: string | null
          employee_id: string
          expiry_date: string | null
          from_state: string | null
          id: string
          recorded_at: string
          recorded_by: string | null
          screening_record_id: string
          tenant_id: string
          to_state: string
        }
        Insert: {
          check_number?: string | null
          employee_id: string
          expiry_date?: string | null
          from_state?: string | null
          id?: string
          recorded_at?: string
          recorded_by?: string | null
          screening_record_id: string
          tenant_id: string
          to_state: string
        }
        Update: {
          check_number?: string | null
          employee_id?: string
          expiry_date?: string | null
          from_state?: string | null
          id?: string
          recorded_at?: string
          recorded_by?: string | null
          screening_record_id?: string
          tenant_id?: string
          to_state?: string
        }
        Relationships: []
      }
      screening_records: {
        Row: {
          application_number: string | null
          check_number: string | null
          created_at: string
          employee_id: string
          expiry_date: string | null
          id: string
          notes: string | null
          outcome: string | null
          risk_assessed_role: string | null
          source: string
          state: string
          tenant_id: string
          updated_at: string
          verified_at: string
          verified_by: string | null
        }
        Insert: {
          application_number?: string | null
          check_number?: string | null
          created_at?: string
          employee_id: string
          expiry_date?: string | null
          id?: string
          notes?: string | null
          outcome?: string | null
          risk_assessed_role?: string | null
          source?: string
          state: string
          tenant_id: string
          updated_at?: string
          verified_at?: string
          verified_by?: string | null
        }
        Update: {
          application_number?: string | null
          check_number?: string | null
          created_at?: string
          employee_id?: string
          expiry_date?: string | null
          id?: string
          notes?: string | null
          outcome?: string | null
          risk_assessed_role?: string | null
          source?: string
          state?: string
          tenant_id?: string
          updated_at?: string
          verified_at?: string
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "screening_records_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "screening_records_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      secure_messages: {
        Row: {
          content_type: string
          created_at: string
          encrypted_content: string
          id: string
          is_read: boolean | null
          metadata: Json | null
          read_at: string | null
          sender_id: string
          tenant_id: string
          thread_id: string
        }
        Insert: {
          content_type?: string
          created_at?: string
          encrypted_content: string
          id?: string
          is_read?: boolean | null
          metadata?: Json | null
          read_at?: string | null
          sender_id: string
          tenant_id: string
          thread_id: string
        }
        Update: {
          content_type?: string
          created_at?: string
          encrypted_content?: string
          id?: string
          is_read?: boolean | null
          metadata?: Json | null
          read_at?: string | null
          sender_id?: string
          tenant_id?: string
          thread_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "secure_messages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "secure_messages_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "message_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      security_logs: {
        Row: {
          action: string
          created_at: string
          execution_trace_id: string | null
          id: string
          metadata: Json | null
          reason: string | null
          risk_level: Database["public"]["Enums"]["risk_level"]
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          execution_trace_id?: string | null
          id?: string
          metadata?: Json | null
          reason?: string | null
          risk_level?: Database["public"]["Enums"]["risk_level"]
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          execution_trace_id?: string | null
          id?: string
          metadata?: Json | null
          reason?: string | null
          risk_level?: Database["public"]["Enums"]["risk_level"]
          tenant_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "security_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      service_change_requests: {
        Row: {
          approval_instance_id: string | null
          budget_ok: boolean | null
          care_plan_id: string | null
          category_code: string | null
          client_id: string
          consent_ok: boolean | null
          created_at: string
          current_value: string | null
          decided_at: string | null
          decided_by: string | null
          decision_notes: string | null
          estimated_cost: number | null
          estimated_period: string | null
          gate_snapshot: Json | null
          id: string
          implemented_at: string | null
          override_reason: string | null
          rationale: string | null
          request_type: string
          requested_by: string | null
          requested_value: string | null
          requester_relationship: string
          status: string
          support_category: string | null
          tenant_id: string
          updated_at: string
          urgency: string
        }
        Insert: {
          approval_instance_id?: string | null
          budget_ok?: boolean | null
          care_plan_id?: string | null
          category_code?: string | null
          client_id: string
          consent_ok?: boolean | null
          created_at?: string
          current_value?: string | null
          decided_at?: string | null
          decided_by?: string | null
          decision_notes?: string | null
          estimated_cost?: number | null
          estimated_period?: string | null
          gate_snapshot?: Json | null
          id?: string
          implemented_at?: string | null
          override_reason?: string | null
          rationale?: string | null
          request_type: string
          requested_by?: string | null
          requested_value?: string | null
          requester_relationship?: string
          status?: string
          support_category?: string | null
          tenant_id: string
          updated_at?: string
          urgency?: string
        }
        Update: {
          approval_instance_id?: string | null
          budget_ok?: boolean | null
          care_plan_id?: string | null
          category_code?: string | null
          client_id?: string
          consent_ok?: boolean | null
          created_at?: string
          current_value?: string | null
          decided_at?: string | null
          decided_by?: string | null
          decision_notes?: string | null
          estimated_cost?: number | null
          estimated_period?: string | null
          gate_snapshot?: Json | null
          id?: string
          implemented_at?: string | null
          override_reason?: string | null
          rationale?: string | null
          request_type?: string
          requested_by?: string | null
          requested_value?: string | null
          requester_relationship?: string
          status?: string
          support_category?: string | null
          tenant_id?: string
          updated_at?: string
          urgency?: string
        }
        Relationships: [
          {
            foreignKeyName: "service_change_requests_approval_instance_id_fkey"
            columns: ["approval_instance_id"]
            isOneToOne: false
            referencedRelation: "approval_instances"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_change_requests_care_plan_id_fkey"
            columns: ["care_plan_id"]
            isOneToOne: false
            referencedRelation: "care_plans"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_change_requests_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_change_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      service_records: {
        Row: {
          budget_after: number | null
          budget_before: number | null
          client_id: string
          created_at: string
          employee_id: string
          hours: number
          id: string
          is_locked: boolean
          locked_at: string | null
          locked_by: string | null
          package_level: number | null
          rate: number
          service_date: string
          service_type: string
          shift_id: string
          status: string
          tenant_id: string
          total: number
        }
        Insert: {
          budget_after?: number | null
          budget_before?: number | null
          client_id: string
          created_at?: string
          employee_id: string
          hours?: number
          id?: string
          is_locked?: boolean
          locked_at?: string | null
          locked_by?: string | null
          package_level?: number | null
          rate?: number
          service_date: string
          service_type?: string
          shift_id: string
          status?: string
          tenant_id: string
          total?: number
        }
        Update: {
          budget_after?: number | null
          budget_before?: number | null
          client_id?: string
          created_at?: string
          employee_id?: string
          hours?: number
          id?: string
          is_locked?: boolean
          locked_at?: string | null
          locked_by?: string | null
          package_level?: number | null
          rate?: number
          service_date?: string
          service_type?: string
          shift_id?: string
          status?: string
          tenant_id?: string
          total?: number
        }
        Relationships: [
          {
            foreignKeyName: "service_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_records_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_records_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "service_records_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_alerts: {
        Row: {
          alert_type: string
          client_id: string | null
          created_at: string
          description: string | null
          employee_id: string | null
          gps_lat: number | null
          gps_lng: number | null
          id: string
          resolution_notes: string | null
          resolved_at: string | null
          resolved_by: string | null
          severity: string
          shift_id: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          alert_type?: string
          client_id?: string | null
          created_at?: string
          description?: string | null
          employee_id?: string | null
          gps_lat?: number | null
          gps_lng?: number | null
          id?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          shift_id?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          alert_type?: string
          client_id?: string | null
          created_at?: string
          description?: string | null
          employee_id?: string | null
          gps_lat?: number | null
          gps_lng?: number | null
          id?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          severity?: string
          shift_id?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_alerts_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_alerts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_alerts_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_alerts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_bids: {
        Row: {
          bidder_employee_id: string
          created_at: string
          distance_km: number | null
          id: string
          incentive_amount: number | null
          match_score: number | null
          original_employee_id: string | null
          responded_at: string | null
          shift_id: string
          status: string
          tenant_id: string
        }
        Insert: {
          bidder_employee_id: string
          created_at?: string
          distance_km?: number | null
          id?: string
          incentive_amount?: number | null
          match_score?: number | null
          original_employee_id?: string | null
          responded_at?: string | null
          shift_id: string
          status?: string
          tenant_id: string
        }
        Update: {
          bidder_employee_id?: string
          created_at?: string
          distance_km?: number | null
          id?: string
          incentive_amount?: number | null
          match_score?: number | null
          original_employee_id?: string | null
          responded_at?: string | null
          shift_id?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_bids_bidder_employee_id_fkey"
            columns: ["bidder_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_bids_original_employee_id_fkey"
            columns: ["original_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_bids_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_bids_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_cancellations: {
        Row: {
          cancelled_at: string
          cancelled_by_kind: string
          claim_id: string | null
          claim_outcome: string
          claim_rule: string | null
          clear_business_days: number | null
          clear_days: number | null
          could_not_refill: boolean
          created_at: string
          created_by: string | null
          fill_shift_id: string | null
          forgone_revenue: number | null
          id: string
          notice_hours: number | null
          pay_item_id: string | null
          reason: string | null
          shift_id: string
          superseded_at: string | null
          tenant_id: string
          term_in_service_agreement: boolean
          worker_had_to_be_paid: boolean
          worker_pay_outcome: string
          worker_pay_window_hours: number
        }
        Insert: {
          cancelled_at?: string
          cancelled_by_kind?: string
          claim_id?: string | null
          claim_outcome: string
          claim_rule?: string | null
          clear_business_days?: number | null
          clear_days?: number | null
          could_not_refill?: boolean
          created_at?: string
          created_by?: string | null
          fill_shift_id?: string | null
          forgone_revenue?: number | null
          id?: string
          notice_hours?: number | null
          pay_item_id?: string | null
          reason?: string | null
          shift_id: string
          superseded_at?: string | null
          tenant_id: string
          term_in_service_agreement?: boolean
          worker_had_to_be_paid?: boolean
          worker_pay_outcome: string
          worker_pay_window_hours: number
        }
        Update: {
          cancelled_at?: string
          cancelled_by_kind?: string
          claim_id?: string | null
          claim_outcome?: string
          claim_rule?: string | null
          clear_business_days?: number | null
          clear_days?: number | null
          could_not_refill?: boolean
          created_at?: string
          created_by?: string | null
          fill_shift_id?: string | null
          forgone_revenue?: number | null
          id?: string
          notice_hours?: number | null
          pay_item_id?: string | null
          reason?: string | null
          shift_id?: string
          superseded_at?: string | null
          tenant_id?: string
          term_in_service_agreement?: boolean
          worker_had_to_be_paid?: boolean
          worker_pay_outcome?: string
          worker_pay_window_hours?: number
        }
        Relationships: [
          {
            foreignKeyName: "shift_cancellations_claim_id_fkey"
            columns: ["claim_id"]
            isOneToOne: false
            referencedRelation: "ndis_claims"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_cancellations_fill_shift_id_fkey"
            columns: ["fill_shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_cancellations_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: true
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_cancellations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_change_notifications: {
        Row: {
          channel: string
          id: string
          message: string | null
          notification_type: string
          recipient_id: string | null
          recipient_type: string
          sent_at: string | null
          shift_id: string
          tenant_id: string
        }
        Insert: {
          channel?: string
          id?: string
          message?: string | null
          notification_type: string
          recipient_id?: string | null
          recipient_type: string
          sent_at?: string | null
          shift_id: string
          tenant_id: string
        }
        Update: {
          channel?: string
          id?: string
          message?: string | null
          notification_type?: string
          recipient_id?: string | null
          recipient_type?: string
          sent_at?: string | null
          shift_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_change_notifications_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_change_notifications_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_completion_steps: {
        Row: {
          completed: boolean
          completed_at: string | null
          completed_by: string | null
          created_at: string
          data: Json | null
          id: string
          is_demo_data: boolean
          shift_id: string
          step_name: string
          step_number: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          completed?: boolean
          completed_at?: string | null
          completed_by?: string | null
          created_at?: string
          data?: Json | null
          id?: string
          is_demo_data?: boolean
          shift_id: string
          step_name: string
          step_number: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          completed?: boolean
          completed_at?: string | null
          completed_by?: string | null
          created_at?: string
          data?: Json | null
          id?: string
          is_demo_data?: boolean
          shift_id?: string
          step_name?: string
          step_number?: number
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_completion_steps_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_compliance_records: {
        Row: {
          checklist_id: string | null
          client_condition_end: string | null
          client_condition_end_notes: string | null
          client_condition_start: string | null
          client_condition_start_notes: string | null
          client_id: string
          completed_at: string | null
          completed_by_user_id: string | null
          created_at: string
          device_user_agent: string | null
          duration_variance_minutes: number | null
          employee_id: string
          escalated_at: string | null
          escalation_reason: string | null
          exit_tasks_summary: string | null
          guardian_acknowledged: boolean | null
          handover_notes: string | null
          has_incident: boolean | null
          id: string
          immediate_risks_identified: boolean | null
          immediate_risks_notes: string | null
          incident_behavioural: boolean | null
          incident_behavioural_desc: string | null
          incident_description: string | null
          incident_environmental: boolean | null
          incident_environmental_desc: string | null
          incident_medication: boolean | null
          incident_medication_desc: string | null
          overall_notes: string | null
          pre_shift_verified: boolean | null
          service_delivery_data: Json | null
          service_types: Json | null
          shift_id: string
          shift_variation: string | null
          signature_data: string | null
          started_at: string | null
          status: string
          tenant_id: string
          updated_at: string
          worker_signature: string | null
        }
        Insert: {
          checklist_id?: string | null
          client_condition_end?: string | null
          client_condition_end_notes?: string | null
          client_condition_start?: string | null
          client_condition_start_notes?: string | null
          client_id: string
          completed_at?: string | null
          completed_by_user_id?: string | null
          created_at?: string
          device_user_agent?: string | null
          duration_variance_minutes?: number | null
          employee_id: string
          escalated_at?: string | null
          escalation_reason?: string | null
          exit_tasks_summary?: string | null
          guardian_acknowledged?: boolean | null
          handover_notes?: string | null
          has_incident?: boolean | null
          id?: string
          immediate_risks_identified?: boolean | null
          immediate_risks_notes?: string | null
          incident_behavioural?: boolean | null
          incident_behavioural_desc?: string | null
          incident_description?: string | null
          incident_environmental?: boolean | null
          incident_environmental_desc?: string | null
          incident_medication?: boolean | null
          incident_medication_desc?: string | null
          overall_notes?: string | null
          pre_shift_verified?: boolean | null
          service_delivery_data?: Json | null
          service_types?: Json | null
          shift_id: string
          shift_variation?: string | null
          signature_data?: string | null
          started_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          worker_signature?: string | null
        }
        Update: {
          checklist_id?: string | null
          client_condition_end?: string | null
          client_condition_end_notes?: string | null
          client_condition_start?: string | null
          client_condition_start_notes?: string | null
          client_id?: string
          completed_at?: string | null
          completed_by_user_id?: string | null
          created_at?: string
          device_user_agent?: string | null
          duration_variance_minutes?: number | null
          employee_id?: string
          escalated_at?: string | null
          escalation_reason?: string | null
          exit_tasks_summary?: string | null
          guardian_acknowledged?: boolean | null
          handover_notes?: string | null
          has_incident?: boolean | null
          id?: string
          immediate_risks_identified?: boolean | null
          immediate_risks_notes?: string | null
          incident_behavioural?: boolean | null
          incident_behavioural_desc?: string | null
          incident_description?: string | null
          incident_environmental?: boolean | null
          incident_environmental_desc?: string | null
          incident_medication?: boolean | null
          incident_medication_desc?: string | null
          overall_notes?: string | null
          pre_shift_verified?: boolean | null
          service_delivery_data?: Json | null
          service_types?: Json | null
          shift_id?: string
          shift_variation?: string | null
          signature_data?: string | null
          started_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          worker_signature?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "shift_compliance_records_checklist_id_fkey"
            columns: ["checklist_id"]
            isOneToOne: false
            referencedRelation: "compliance_checklists"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_compliance_records_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_compliance_records_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_compliance_records_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_compliance_records_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_compliance_responses: {
        Row: {
          checklist_item_id: string
          completed_at: string | null
          completed_by: string | null
          compliance_record_id: string
          created_at: string
          id: string
          is_completed: boolean | null
          photo_path: string | null
          selected_option: string | null
          tenant_id: string
          text_value: string | null
          updated_at: string
        }
        Insert: {
          checklist_item_id: string
          completed_at?: string | null
          completed_by?: string | null
          compliance_record_id: string
          created_at?: string
          id?: string
          is_completed?: boolean | null
          photo_path?: string | null
          selected_option?: string | null
          tenant_id: string
          text_value?: string | null
          updated_at?: string
        }
        Update: {
          checklist_item_id?: string
          completed_at?: string | null
          completed_by?: string | null
          compliance_record_id?: string
          created_at?: string
          id?: string
          is_completed?: boolean | null
          photo_path?: string | null
          selected_option?: string | null
          tenant_id?: string
          text_value?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_compliance_responses_checklist_item_id_fkey"
            columns: ["checklist_item_id"]
            isOneToOne: false
            referencedRelation: "compliance_checklist_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_compliance_responses_compliance_record_id_fkey"
            columns: ["compliance_record_id"]
            isOneToOne: false
            referencedRelation: "shift_compliance_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_compliance_responses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_cost_estimates: {
        Row: {
          billing_unit: string | null
          breakdown: string | null
          computed_at: string
          computed_by: string | null
          day_type: string | null
          employee_id: string | null
          employment_type: string | null
          est_hours: number | null
          est_margin: number | null
          est_paid_hours: number | null
          est_revenue: number | null
          est_wage: number | null
          is_casual: boolean | null
          pay_point: number | null
          rate_verified: boolean | null
          schads_level: number | null
          shift_id: string
          stream: string | null
          tenant_id: string
        }
        Insert: {
          billing_unit?: string | null
          breakdown?: string | null
          computed_at?: string
          computed_by?: string | null
          day_type?: string | null
          employee_id?: string | null
          employment_type?: string | null
          est_hours?: number | null
          est_margin?: number | null
          est_paid_hours?: number | null
          est_revenue?: number | null
          est_wage?: number | null
          is_casual?: boolean | null
          pay_point?: number | null
          rate_verified?: boolean | null
          schads_level?: number | null
          shift_id: string
          stream?: string | null
          tenant_id: string
        }
        Update: {
          billing_unit?: string | null
          breakdown?: string | null
          computed_at?: string
          computed_by?: string | null
          day_type?: string | null
          employee_id?: string | null
          employment_type?: string | null
          est_hours?: number | null
          est_margin?: number | null
          est_paid_hours?: number | null
          est_revenue?: number | null
          est_wage?: number | null
          is_casual?: boolean | null
          pay_point?: number | null
          rate_verified?: boolean | null
          schads_level?: number | null
          shift_id?: string
          stream?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_cost_estimates_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_cost_estimates_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: true
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_cost_estimates_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_notes: {
        Row: {
          client_id: string
          compliance_record_id: string | null
          content: string
          created_at: string
          employee_id: string
          id: string
          is_ai_generated: boolean
          is_mandatory: boolean | null
          note_type: string
          photo_paths: Json | null
          shift_id: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          compliance_record_id?: string | null
          content: string
          created_at?: string
          employee_id: string
          id?: string
          is_ai_generated?: boolean
          is_mandatory?: boolean | null
          note_type?: string
          photo_paths?: Json | null
          shift_id: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          compliance_record_id?: string | null
          content?: string
          created_at?: string
          employee_id?: string
          id?: string
          is_ai_generated?: boolean
          is_mandatory?: boolean | null
          note_type?: string
          photo_paths?: Json | null
          shift_id?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_notes_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_notes_compliance_record_id_fkey"
            columns: ["compliance_record_id"]
            isOneToOne: false
            referencedRelation: "shift_compliance_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_notes_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_notes_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_offers: {
        Row: {
          expires_at: string | null
          id: string
          note: string | null
          offered_at: string | null
          offered_by: string | null
          offered_to_employee_id: string
          responded_at: string | null
          shift_id: string
          status: string
          tenant_id: string
        }
        Insert: {
          expires_at?: string | null
          id?: string
          note?: string | null
          offered_at?: string | null
          offered_by?: string | null
          offered_to_employee_id: string
          responded_at?: string | null
          shift_id: string
          status?: string
          tenant_id: string
        }
        Update: {
          expires_at?: string | null
          id?: string
          note?: string | null
          offered_at?: string | null
          offered_by?: string | null
          offered_to_employee_id?: string
          responded_at?: string | null
          shift_id?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_offers_offered_to_employee_id_fkey"
            columns: ["offered_to_employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_offers_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_offers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_pay: {
        Row: {
          allowance_amount: number | null
          base_rate: number | null
          billable_amount: number
          billable_rate: number
          cost_amount: number
          created_at: string
          employee_id: string
          hourly_rate: number
          hours_worked: number
          id: string
          is_locked: boolean
          loading_amount: number | null
          locked_at: string | null
          margin_amount: number
          overtime_amount: number | null
          overtime_hours: number | null
          pay_amount: number
          pay_type: string
          penalty_multiplier: number | null
          penalty_type: string | null
          schads_level: number | null
          shift_id: string
          tenant_id: string
        }
        Insert: {
          allowance_amount?: number | null
          base_rate?: number | null
          billable_amount?: number
          billable_rate?: number
          cost_amount?: number
          created_at?: string
          employee_id: string
          hourly_rate?: number
          hours_worked?: number
          id?: string
          is_locked?: boolean
          loading_amount?: number | null
          locked_at?: string | null
          margin_amount?: number
          overtime_amount?: number | null
          overtime_hours?: number | null
          pay_amount?: number
          pay_type?: string
          penalty_multiplier?: number | null
          penalty_type?: string | null
          schads_level?: number | null
          shift_id: string
          tenant_id: string
        }
        Update: {
          allowance_amount?: number | null
          base_rate?: number | null
          billable_amount?: number
          billable_rate?: number
          cost_amount?: number
          created_at?: string
          employee_id?: string
          hourly_rate?: number
          hours_worked?: number
          id?: string
          is_locked?: boolean
          loading_amount?: number | null
          locked_at?: string | null
          margin_amount?: number
          overtime_amount?: number | null
          overtime_hours?: number | null
          pay_amount?: number
          pay_type?: string
          penalty_multiplier?: number | null
          penalty_type?: string | null
          schads_level?: number | null
          shift_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_pay_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_pay_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_pay_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      shift_service_entries: {
        Row: {
          compliance_record_id: string | null
          created_at: string
          data: Json
          id: string
          service_type: string
          shift_id: string
          tenant_id: string
        }
        Insert: {
          compliance_record_id?: string | null
          created_at?: string
          data?: Json
          id?: string
          service_type: string
          shift_id: string
          tenant_id: string
        }
        Update: {
          compliance_record_id?: string | null
          created_at?: string
          data?: Json
          id?: string
          service_type?: string
          shift_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "shift_service_entries_compliance_record_id_fkey"
            columns: ["compliance_record_id"]
            isOneToOne: false
            referencedRelation: "shift_compliance_records"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_service_entries_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "shift_service_entries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sign_requests: {
        Row: {
          created_at: string
          created_by: string | null
          document_name: string
          expires_at: string | null
          file_path: string | null
          id: string
          signed_at: string | null
          signer_email: string
          signer_name: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          document_name: string
          expires_at?: string | null
          file_path?: string | null
          id?: string
          signed_at?: string | null
          signer_email: string
          signer_name?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          document_name?: string
          expires_at?: string | null
          file_path?: string | null
          id?: string
          signed_at?: string | null
          signer_email?: string
          signer_name?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sign_requests_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_absences: {
        Row: {
          agreement_permits_irss: boolean
          client_id: string
          created_at: string
          created_by: string | null
          from_date: string
          house_id: string
          id: string
          reason: string | null
          tenant_id: string
          to_date: string
          treatment: string
        }
        Insert: {
          agreement_permits_irss?: boolean
          client_id: string
          created_at?: string
          created_by?: string | null
          from_date: string
          house_id: string
          id?: string
          reason?: string | null
          tenant_id: string
          to_date: string
          treatment?: string
        }
        Update: {
          agreement_permits_irss?: boolean
          client_id?: string
          created_at?: string
          created_by?: string | null
          from_date?: string
          house_id?: string
          id?: string
          reason?: string | null
          tenant_id?: string
          to_date?: string
          treatment?: string
        }
        Relationships: [
          {
            foreignKeyName: "sil_absences_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_absences_house_id_fkey"
            columns: ["house_id"]
            isOneToOne: false
            referencedRelation: "sil_houses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_absences_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_coverage_shifts: {
        Row: {
          coverage_type: string
          created_at: string
          created_by: string | null
          employee_id: string | null
          end_time: string
          house_id: string
          id: string
          notes: string | null
          shift_date: string
          start_time: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          coverage_type?: string
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          end_time: string
          house_id: string
          id?: string
          notes?: string | null
          shift_date: string
          start_time: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          coverage_type?: string
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          end_time?: string
          house_id?: string
          id?: string
          notes?: string | null
          shift_date?: string
          start_time?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sil_coverage_shifts_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_coverage_shifts_house_id_fkey"
            columns: ["house_id"]
            isOneToOne: false
            referencedRelation: "sil_houses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_coverage_shifts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_handovers: {
        Row: {
          acknowledged_at: string | null
          acknowledged_by: string | null
          content: Json
          created_at: string
          created_by: string | null
          from_coverage_shift_id: string | null
          house_id: string
          id: string
          tenant_id: string
          to_coverage_shift_id: string | null
        }
        Insert: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          content?: Json
          created_at?: string
          created_by?: string | null
          from_coverage_shift_id?: string | null
          house_id: string
          id?: string
          tenant_id: string
          to_coverage_shift_id?: string | null
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          content?: Json
          created_at?: string
          created_by?: string | null
          from_coverage_shift_id?: string | null
          house_id?: string
          id?: string
          tenant_id?: string
          to_coverage_shift_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sil_handovers_from_coverage_shift_id_fkey"
            columns: ["from_coverage_shift_id"]
            isOneToOne: false
            referencedRelation: "sil_coverage_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_handovers_house_id_fkey"
            columns: ["house_id"]
            isOneToOne: false
            referencedRelation: "sil_houses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_handovers_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_handovers_to_coverage_shift_id_fkey"
            columns: ["to_coverage_shift_id"]
            isOneToOne: false
            referencedRelation: "sil_coverage_shifts"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_houses: {
        Row: {
          access_notes: string | null
          address: string | null
          capacity: number
          created_at: string
          created_by: string | null
          emergency_plan_ref: string | null
          high_intensity: boolean
          id: string
          is_active: boolean
          name: string
          sda_enrolled: boolean
          sda_reference: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          access_notes?: string | null
          address?: string | null
          capacity?: number
          created_at?: string
          created_by?: string | null
          emergency_plan_ref?: string | null
          high_intensity?: boolean
          id?: string
          is_active?: boolean
          name: string
          sda_enrolled?: boolean
          sda_reference?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          access_notes?: string | null
          address?: string | null
          capacity?: number
          created_at?: string
          created_by?: string | null
          emergency_plan_ref?: string | null
          high_intensity?: boolean
          id?: string
          is_active?: boolean
          name?: string
          sda_enrolled?: boolean
          sda_reference?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sil_houses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_reconciliation_lines: {
        Row: {
          amount: number
          claim_id: string | null
          client_id: string | null
          created_at: string
          id: string
          kind: string
          minutes: number
          note: string | null
          quantity: number
          rate_window: string | null
          reconciliation_id: string
          service_date: string
          share_fraction: number | null
          support_item_number: string | null
          tenant_id: string
          unit: string
          unit_price: number
        }
        Insert: {
          amount?: number
          claim_id?: string | null
          client_id?: string | null
          created_at?: string
          id?: string
          kind: string
          minutes?: number
          note?: string | null
          quantity?: number
          rate_window?: string | null
          reconciliation_id: string
          service_date: string
          share_fraction?: number | null
          support_item_number?: string | null
          tenant_id: string
          unit?: string
          unit_price?: number
        }
        Update: {
          amount?: number
          claim_id?: string | null
          client_id?: string | null
          created_at?: string
          id?: string
          kind?: string
          minutes?: number
          note?: string | null
          quantity?: number
          rate_window?: string | null
          reconciliation_id?: string
          service_date?: string
          share_fraction?: number | null
          support_item_number?: string | null
          tenant_id?: string
          unit?: string
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "sil_reconciliation_lines_claim_id_fkey"
            columns: ["claim_id"]
            isOneToOne: false
            referencedRelation: "ndis_claims"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_reconciliation_lines_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_reconciliation_lines_reconciliation_id_fkey"
            columns: ["reconciliation_id"]
            isOneToOne: false
            referencedRelation: "sil_reconciliations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_reconciliation_lines_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_reconciliations: {
        Row: {
          claimed_at: string | null
          claimed_by: string | null
          created_at: string
          created_by: string | null
          house_id: string
          id: string
          period_end: string
          period_start: string
          status: string
          summary: Json
          tenant_id: string
        }
        Insert: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          created_by?: string | null
          house_id: string
          id?: string
          period_end: string
          period_start: string
          status?: string
          summary?: Json
          tenant_id: string
        }
        Update: {
          claimed_at?: string | null
          claimed_by?: string | null
          created_at?: string
          created_by?: string | null
          house_id?: string
          id?: string
          period_end?: string
          period_start?: string
          status?: string
          summary?: Json
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sil_reconciliations_house_id_fkey"
            columns: ["house_id"]
            isOneToOne: false
            referencedRelation: "sil_houses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_reconciliations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_residencies: {
        Row: {
          client_id: string
          created_at: string
          created_by: string | null
          house_id: string
          id: string
          move_in_date: string
          move_out_date: string | null
          notes: string | null
          related_party_declared: boolean
          room: string | null
          tenancy_reference: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          created_by?: string | null
          house_id: string
          id?: string
          move_in_date?: string
          move_out_date?: string | null
          notes?: string | null
          related_party_declared?: boolean
          room?: string | null
          tenancy_reference?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          created_by?: string | null
          house_id?: string
          id?: string
          move_in_date?: string
          move_out_date?: string | null
          notes?: string | null
          related_party_declared?: boolean
          room?: string | null
          tenancy_reference?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "sil_residencies_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_residencies_house_id_fkey"
            columns: ["house_id"]
            isOneToOne: false
            referencedRelation: "sil_houses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_residencies_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_roc_blocks: {
        Row: {
          coverage_type: string
          created_at: string
          day_of_week: number
          end_time: string
          id: string
          ratio_label: string | null
          roc_version_id: string
          shares: Json
          start_time: string
          tenant_id: string
          worker_count: number
        }
        Insert: {
          coverage_type?: string
          created_at?: string
          day_of_week: number
          end_time: string
          id?: string
          ratio_label?: string | null
          roc_version_id: string
          shares?: Json
          start_time: string
          tenant_id: string
          worker_count?: number
        }
        Update: {
          coverage_type?: string
          created_at?: string
          day_of_week?: number
          end_time?: string
          id?: string
          ratio_label?: string | null
          roc_version_id?: string
          shares?: Json
          start_time?: string
          tenant_id?: string
          worker_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "sil_roc_blocks_roc_version_id_fkey"
            columns: ["roc_version_id"]
            isOneToOne: false
            referencedRelation: "sil_roc_versions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_roc_blocks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sil_roc_versions: {
        Row: {
          activated_at: string | null
          activated_by: string | null
          created_at: string
          created_by: string | null
          effective_from: string
          effective_to: string | null
          house_id: string
          id: string
          ndia_submitted: boolean
          notes: string | null
          status: string
          tenant_id: string
          updated_at: string
          version_no: number
        }
        Insert: {
          activated_at?: string | null
          activated_by?: string | null
          created_at?: string
          created_by?: string | null
          effective_from: string
          effective_to?: string | null
          house_id: string
          id?: string
          ndia_submitted?: boolean
          notes?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
          version_no: number
        }
        Update: {
          activated_at?: string | null
          activated_by?: string | null
          created_at?: string
          created_by?: string | null
          effective_from?: string
          effective_to?: string | null
          house_id?: string
          id?: string
          ndia_submitted?: boolean
          notes?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
          version_no?: number
        }
        Relationships: [
          {
            foreignKeyName: "sil_roc_versions_house_id_fkey"
            columns: ["house_id"]
            isOneToOne: false
            referencedRelation: "sil_houses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sil_roc_versions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sleepover_periods: {
        Row: {
          coverage_shift_id: string | null
          created_at: string
          created_by: string | null
          employee_id: string | null
          end_ts: string | null
          id: string
          note: string | null
          shift_id: string | null
          source: string
          start_ts: string
          tenant_id: string
        }
        Insert: {
          coverage_shift_id?: string | null
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          end_ts?: string | null
          id?: string
          note?: string | null
          shift_id?: string | null
          source?: string
          start_ts: string
          tenant_id: string
        }
        Update: {
          coverage_shift_id?: string | null
          created_at?: string
          created_by?: string | null
          employee_id?: string | null
          end_ts?: string | null
          id?: string
          note?: string | null
          shift_id?: string | null
          source?: string
          start_ts?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sleepover_periods_coverage_shift_id_fkey"
            columns: ["coverage_shift_id"]
            isOneToOne: false
            referencedRelation: "sil_coverage_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sleepover_periods_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sleepover_periods_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sleepover_periods_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sms_logs: {
        Row: {
          created_at: string
          created_by: string | null
          direction: string
          error_message: string | null
          id: string
          idempotency_key: string | null
          message: string
          phone_number: string
          provider_sid: string | null
          status: string
          tenant_id: string
          triggered_by: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          direction?: string
          error_message?: string | null
          id?: string
          idempotency_key?: string | null
          message: string
          phone_number: string
          provider_sid?: string | null
          status?: string
          tenant_id: string
          triggered_by?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          direction?: string
          error_message?: string | null
          id?: string
          idempotency_key?: string | null
          message?: string
          phone_number?: string
          provider_sid?: string | null
          status?: string
          tenant_id?: string
          triggered_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sms_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sms_suppression: {
        Row: {
          created_at: string
          phone_number: string
          reason: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          phone_number: string
          reason?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          phone_number?: string
          reason?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sms_suppression_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      social_posts: {
        Row: {
          content: string
          created_at: string
          created_by: string | null
          engagement_count: number | null
          id: string
          media_url: string | null
          platform: string
          published_at: string | null
          scheduled_at: string | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          content: string
          created_at?: string
          created_by?: string | null
          engagement_count?: number | null
          id?: string
          media_url?: string | null
          platform?: string
          published_at?: string | null
          scheduled_at?: string | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          content?: string
          created_at?: string
          created_by?: string | null
          engagement_count?: number | null
          id?: string
          media_url?: string | null
          platform?: string
          published_at?: string | null
          scheduled_at?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "social_posts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      sso_configs: {
        Row: {
          created_at: string | null
          domain: string
          enabled: boolean | null
          enforce_sso: boolean | null
          google_hd: string | null
          id: string
          provider: string
          saml_certificate: string | null
          saml_entity_id: string | null
          saml_sso_url: string | null
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          domain: string
          enabled?: boolean | null
          enforce_sso?: boolean | null
          google_hd?: string | null
          id?: string
          provider: string
          saml_certificate?: string | null
          saml_entity_id?: string | null
          saml_sso_url?: string | null
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          domain?: string
          enabled?: boolean | null
          enforce_sso?: boolean | null
          google_hd?: string | null
          id?: string
          provider?: string
          saml_certificate?: string | null
          saml_entity_id?: string | null
          saml_sso_url?: string | null
          tenant_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "sso_configs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_movements: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          order_id: string | null
          product_id: string
          quantity: number
          reference: string | null
          tenant_id: string
          type: Database["public"]["Enums"]["stock_movement_type"]
          warehouse_id: string | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          order_id?: string | null
          product_id: string
          quantity: number
          reference?: string | null
          tenant_id: string
          type: Database["public"]["Enums"]["stock_movement_type"]
          warehouse_id?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          order_id?: string | null
          product_id?: string
          quantity?: number
          reference?: string | null
          tenant_id?: string
          type?: Database["public"]["Enums"]["stock_movement_type"]
          warehouse_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_movements_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "sales_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "products"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_movements_warehouse_id_fkey"
            columns: ["warehouse_id"]
            isOneToOne: false
            referencedRelation: "warehouses"
            referencedColumns: ["id"]
          },
        ]
      }
      subcontractor_requirements: {
        Row: {
          doc_type: string
          entity_type: string
          has_expiry: boolean
          id: string
          is_required: boolean
          label: string
          sort_order: number
        }
        Insert: {
          doc_type: string
          entity_type: string
          has_expiry?: boolean
          id?: string
          is_required?: boolean
          label: string
          sort_order?: number
        }
        Update: {
          doc_type?: string
          entity_type?: string
          has_expiry?: boolean
          id?: string
          is_required?: boolean
          label?: string
          sort_order?: number
        }
        Relationships: []
      }
      subcontractor_shift_claims: {
        Row: {
          approved_gross: number | null
          approved_item: string | null
          coordinator_reviewed_at: string | null
          coordinator_reviewed_by: string | null
          created_at: string
          entity_id: string
          hours: number | null
          id: string
          mirror_client_id: string
          notes: string | null
          participant_id: string
          provider_id: string
          prtcas_reviewed_at: string | null
          prtcas_reviewed_by: string | null
          remittance_id: string | null
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          service_type: string | null
          shift_date: string | null
          shift_id: string
          status: string
          subcontractor_tenant_id: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          approved_gross?: number | null
          approved_item?: string | null
          coordinator_reviewed_at?: string | null
          coordinator_reviewed_by?: string | null
          created_at?: string
          entity_id: string
          hours?: number | null
          id?: string
          mirror_client_id: string
          notes?: string | null
          participant_id: string
          provider_id: string
          prtcas_reviewed_at?: string | null
          prtcas_reviewed_by?: string | null
          remittance_id?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          service_type?: string | null
          shift_date?: string | null
          shift_id: string
          status?: string
          subcontractor_tenant_id: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          approved_gross?: number | null
          approved_item?: string | null
          coordinator_reviewed_at?: string | null
          coordinator_reviewed_by?: string | null
          created_at?: string
          entity_id?: string
          hours?: number | null
          id?: string
          mirror_client_id?: string
          notes?: string | null
          participant_id?: string
          provider_id?: string
          prtcas_reviewed_at?: string | null
          prtcas_reviewed_by?: string | null
          remittance_id?: string | null
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          service_type?: string | null
          shift_date?: string | null
          shift_id?: string
          status?: string
          subcontractor_tenant_id?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: []
      }
      submission_events: {
        Row: {
          actor: string | null
          detail: Json
          event_type: string
          id: string
          occurred_at: string
          submission_id: string
          tenant_id: string
        }
        Insert: {
          actor?: string | null
          detail?: Json
          event_type: string
          id?: string
          occurred_at?: string
          submission_id: string
          tenant_id: string
        }
        Update: {
          actor?: string | null
          detail?: Json
          event_type?: string
          id?: string
          occurred_at?: string
          submission_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "submission_events_submission_id_fkey"
            columns: ["submission_id"]
            isOneToOne: false
            referencedRelation: "form_submissions"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_plans: {
        Row: {
          annual_price_cents: number | null
          billing_unit: string
          code: string
          created_at: string
          display_name: string
          display_order: number
          features: Json
          id: string
          is_public: boolean
          max_active_clients_per_capability: number | null
          max_capabilities: number | null
          min_seats: number
          monthly_price_cents: number | null
          stripe_price_annual_id: string | null
          stripe_price_monthly_id: string | null
          updated_at: string
        }
        Insert: {
          annual_price_cents?: number | null
          billing_unit?: string
          code: string
          created_at?: string
          display_name: string
          display_order: number
          features?: Json
          id?: string
          is_public?: boolean
          max_active_clients_per_capability?: number | null
          max_capabilities?: number | null
          min_seats?: number
          monthly_price_cents?: number | null
          stripe_price_annual_id?: string | null
          stripe_price_monthly_id?: string | null
          updated_at?: string
        }
        Update: {
          annual_price_cents?: number | null
          billing_unit?: string
          code?: string
          created_at?: string
          display_name?: string
          display_order?: number
          features?: Json
          id?: string
          is_public?: boolean
          max_active_clients_per_capability?: number | null
          max_capabilities?: number | null
          min_seats?: number
          monthly_price_cents?: number | null
          stripe_price_annual_id?: string | null
          stripe_price_monthly_id?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      subscriptions: {
        Row: {
          billing_cycle: string | null
          billing_cycle_start: string
          created_at: string
          created_by: string | null
          current_period_end: string | null
          current_usage: number
          deleted_at: string | null
          end_date: string | null
          id: string
          monthly_limit: number
          name: string
          next_invoice_date: string | null
          partner_id: string | null
          plan_code: string | null
          recurring_amount: number | null
          recurring_interval: string
          seats: number | null
          seats_synced_at: string | null
          start_date: string
          status: string
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          tenant_id: string
          trial_ends_at: string | null
          updated_at: string
        }
        Insert: {
          billing_cycle?: string | null
          billing_cycle_start?: string
          created_at?: string
          created_by?: string | null
          current_period_end?: string | null
          current_usage?: number
          deleted_at?: string | null
          end_date?: string | null
          id?: string
          monthly_limit?: number
          name?: string
          next_invoice_date?: string | null
          partner_id?: string | null
          plan_code?: string | null
          recurring_amount?: number | null
          recurring_interval?: string
          seats?: number | null
          seats_synced_at?: string | null
          start_date?: string
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          tenant_id: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Update: {
          billing_cycle?: string | null
          billing_cycle_start?: string
          created_at?: string
          created_by?: string | null
          current_period_end?: string | null
          current_usage?: number
          deleted_at?: string | null
          end_date?: string | null
          id?: string
          monthly_limit?: number
          name?: string
          next_invoice_date?: string | null
          partner_id?: string | null
          plan_code?: string | null
          recurring_amount?: number | null
          recurring_interval?: string
          seats?: number | null
          seats_synced_at?: string | null
          start_date?: string
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          tenant_id?: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscriptions_plan_code_fkey"
            columns: ["plan_code"]
            isOneToOne: false
            referencedRelation: "subscription_plans"
            referencedColumns: ["code"]
          },
          {
            foreignKeyName: "subscriptions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      super_batches: {
        Row: {
          completed_at: string | null
          created_at: string
          created_by: string | null
          employee_count: number
          error_message: string | null
          id: string
          idempotency_key: string | null
          payroll_run_id: string | null
          provider: string
          provider_reference_id: string | null
          status: string
          submitted_at: string | null
          tenant_id: string
          total_amount: number
          updated_at: string
        }
        Insert: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          employee_count?: number
          error_message?: string | null
          id?: string
          idempotency_key?: string | null
          payroll_run_id?: string | null
          provider?: string
          provider_reference_id?: string | null
          status?: string
          submitted_at?: string | null
          tenant_id: string
          total_amount?: number
          updated_at?: string
        }
        Update: {
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          employee_count?: number
          error_message?: string | null
          id?: string
          idempotency_key?: string | null
          payroll_run_id?: string | null
          provider?: string
          provider_reference_id?: string | null
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          total_amount?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "super_batches_payroll_run_id_fkey"
            columns: ["payroll_run_id"]
            isOneToOne: false
            referencedRelation: "payroll_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "super_batches_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      super_records: {
        Row: {
          batch_id: string | null
          created_at: string
          due_date: string | null
          employee_id: string
          fund_abn: string | null
          fund_name: string
          id: string
          member_number: string | null
          paid_at: string | null
          payroll_entry_id: string | null
          payroll_run_id: string | null
          provider_reference: string | null
          provider_status: string | null
          status: string
          super_amount: number
          tenant_id: string
        }
        Insert: {
          batch_id?: string | null
          created_at?: string
          due_date?: string | null
          employee_id: string
          fund_abn?: string | null
          fund_name?: string
          id?: string
          member_number?: string | null
          paid_at?: string | null
          payroll_entry_id?: string | null
          payroll_run_id?: string | null
          provider_reference?: string | null
          provider_status?: string | null
          status?: string
          super_amount?: number
          tenant_id: string
        }
        Update: {
          batch_id?: string | null
          created_at?: string
          due_date?: string | null
          employee_id?: string
          fund_abn?: string | null
          fund_name?: string
          id?: string
          member_number?: string | null
          paid_at?: string | null
          payroll_entry_id?: string | null
          payroll_run_id?: string | null
          provider_reference?: string | null
          provider_status?: string | null
          status?: string
          super_amount?: number
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "super_records_batch_id_fkey"
            columns: ["batch_id"]
            isOneToOne: false
            referencedRelation: "super_batches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "super_records_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "super_records_payroll_entry_id_fkey"
            columns: ["payroll_entry_id"]
            isOneToOne: false
            referencedRelation: "payroll_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "super_records_payroll_run_id_fkey"
            columns: ["payroll_run_id"]
            isOneToOne: false
            referencedRelation: "payroll_runs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "super_records_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      supplier_invoices: {
        Row: {
          created_at: string
          created_by: string | null
          deleted_at: string | null
          due_date: string | null
          id: string
          invoice_number: string | null
          notes: string | null
          partner_id: string | null
          purchase_order_id: string | null
          status: string
          subtotal: number
          tax_amount: number
          tenant_id: string
          total: number
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          due_date?: string | null
          id?: string
          invoice_number?: string | null
          notes?: string | null
          partner_id?: string | null
          purchase_order_id?: string | null
          status?: string
          subtotal?: number
          tax_amount?: number
          tenant_id: string
          total?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          due_date?: string | null
          id?: string
          invoice_number?: string | null
          notes?: string | null
          partner_id?: string | null
          purchase_order_id?: string | null
          status?: string
          subtotal?: number
          tax_amount?: number
          tenant_id?: string
          total?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "supplier_invoices_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_invoices_purchase_order_id_fkey"
            columns: ["purchase_order_id"]
            isOneToOne: false
            referencedRelation: "purchase_orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "supplier_invoices_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      suppressed_emails: {
        Row: {
          created_at: string
          email: string
          id: string
          metadata: Json | null
          reason: string
        }
        Insert: {
          created_at?: string
          email: string
          id?: string
          metadata?: Json | null
          reason: string
        }
        Update: {
          created_at?: string
          email?: string
          id?: string
          metadata?: Json | null
          reason?: string
        }
        Relationships: []
      }
      survey_responses: {
        Row: {
          answers: Json
          created_at: string
          id: string
          partner_id: string | null
          respondent_email: string | null
          respondent_name: string | null
          submitted_at: string
          survey_id: string
          tenant_id: string
        }
        Insert: {
          answers?: Json
          created_at?: string
          id?: string
          partner_id?: string | null
          respondent_email?: string | null
          respondent_name?: string | null
          submitted_at?: string
          survey_id: string
          tenant_id: string
        }
        Update: {
          answers?: Json
          created_at?: string
          id?: string
          partner_id?: string | null
          respondent_email?: string | null
          respondent_name?: string | null
          submitted_at?: string
          survey_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "survey_responses_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "survey_responses_survey_id_fkey"
            columns: ["survey_id"]
            isOneToOne: false
            referencedRelation: "surveys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "survey_responses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      surveys: {
        Row: {
          ai_model: string | null
          ai_prompt: string | null
          ai_source: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          description: string | null
          form_kind: string
          generated_at: string | null
          generated_by_ai: boolean
          id: string
          is_published: boolean
          questions: Json
          response_count: number | null
          reviewed_at: string | null
          reviewed_by: string | null
          schema_version: number
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          ai_model?: string | null
          ai_prompt?: string | null
          ai_source?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          form_kind?: string
          generated_at?: string | null
          generated_by_ai?: boolean
          id?: string
          is_published?: boolean
          questions?: Json
          response_count?: number | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          schema_version?: number
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          ai_model?: string | null
          ai_prompt?: string | null
          ai_source?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          form_kind?: string
          generated_at?: string | null
          generated_by_ai?: boolean
          id?: string
          is_published?: boolean
          questions?: Json
          response_count?: number | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          schema_version?: number
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "surveys_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      system_alerts: {
        Row: {
          alert_type: string
          created_at: string
          id: string
          message: string
          metadata: Json | null
          resolved: boolean
          resolved_at: string | null
          severity: string
          tenant_id: string
        }
        Insert: {
          alert_type: string
          created_at?: string
          id?: string
          message: string
          metadata?: Json | null
          resolved?: boolean
          resolved_at?: string | null
          severity?: string
          tenant_id: string
        }
        Update: {
          alert_type?: string
          created_at?: string
          id?: string
          message?: string
          metadata?: Json | null
          resolved?: boolean
          resolved_at?: string | null
          severity?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "system_alerts_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      system_escalations: {
        Row: {
          assigned_to: string | null
          created_at: string
          entity_id: string
          entity_type: string
          escalation_type: string
          id: string
          resolution_notes: string | null
          resolved_at: string | null
          severity: string
          status: string
          tenant_id: string
        }
        Insert: {
          assigned_to?: string | null
          created_at?: string
          entity_id: string
          entity_type: string
          escalation_type: string
          id?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          severity?: string
          status?: string
          tenant_id: string
        }
        Update: {
          assigned_to?: string | null
          created_at?: string
          entity_id?: string
          entity_type?: string
          escalation_type?: string
          id?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          severity?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "system_escalations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      system_events: {
        Row: {
          created_at: string
          event_name: string
          event_signature: string | null
          execution_trace_id: string | null
          id: string
          payload: Json | null
          processed: boolean
          source_module: string | null
          source_user_id: string | null
          status: string | null
          tenant_id: string
        }
        Insert: {
          created_at?: string
          event_name: string
          event_signature?: string | null
          execution_trace_id?: string | null
          id?: string
          payload?: Json | null
          processed?: boolean
          source_module?: string | null
          source_user_id?: string | null
          status?: string | null
          tenant_id: string
        }
        Update: {
          created_at?: string
          event_name?: string
          event_signature?: string | null
          execution_trace_id?: string | null
          id?: string
          payload?: Json | null
          processed?: boolean
          source_module?: string | null
          source_user_id?: string | null
          status?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "system_events_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      system_events_archive: {
        Row: {
          archived_at: string
          created_at: string
          event_name: string
          id: string
          payload: Json | null
          source_module: string | null
          source_user_id: string | null
          status: string | null
          tenant_id: string
        }
        Insert: {
          archived_at?: string
          created_at: string
          event_name: string
          id: string
          payload?: Json | null
          source_module?: string | null
          source_user_id?: string | null
          status?: string | null
          tenant_id: string
        }
        Update: {
          archived_at?: string
          created_at?: string
          event_name?: string
          id?: string
          payload?: Json | null
          source_module?: string | null
          source_user_id?: string | null
          status?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      system_health_metrics: {
        Row: {
          id: string
          metadata: Json | null
          metric_name: string
          metric_value: number | null
          recorded_at: string | null
          tenant_id: string
        }
        Insert: {
          id?: string
          metadata?: Json | null
          metric_name: string
          metric_value?: number | null
          recorded_at?: string | null
          tenant_id: string
        }
        Update: {
          id?: string
          metadata?: Json | null
          metric_name?: string
          metric_value?: number | null
          recorded_at?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      task_comments: {
        Row: {
          author_id: string | null
          body: string
          created_at: string
          id: string
          task_id: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          author_id?: string | null
          body: string
          created_at?: string
          id?: string
          task_id: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          body?: string
          created_at?: string
          id?: string
          task_id?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_comments_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_comments_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          assigned_to: string | null
          created_at: string
          created_by: string | null
          description: string | null
          due_date: string | null
          id: string
          is_demo_data: boolean
          priority: Database["public"]["Enums"]["task_priority"]
          project_id: string | null
          status: Database["public"]["Enums"]["task_status"]
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          due_date?: string | null
          id?: string
          is_demo_data?: boolean
          priority?: Database["public"]["Enums"]["task_priority"]
          project_id?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          due_date?: string | null
          id?: string
          is_demo_data?: boolean
          priority?: Database["public"]["Enums"]["task_priority"]
          project_id?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tasks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_ai_connections: {
        Row: {
          api_key_enc: string | null
          created_at: string
          created_by: string | null
          endpoint_url: string | null
          is_active: boolean
          last_error: string | null
          last_used_at: string | null
          model: string | null
          provider: string
          tenant_id: string
          updated_at: string
          verified_at: string | null
        }
        Insert: {
          api_key_enc?: string | null
          created_at?: string
          created_by?: string | null
          endpoint_url?: string | null
          is_active?: boolean
          last_error?: string | null
          last_used_at?: string | null
          model?: string | null
          provider: string
          tenant_id: string
          updated_at?: string
          verified_at?: string | null
        }
        Update: {
          api_key_enc?: string | null
          created_at?: string
          created_by?: string | null
          endpoint_url?: string | null
          is_active?: boolean
          last_error?: string | null
          last_used_at?: string | null
          model?: string | null
          provider?: string
          tenant_id?: string
          updated_at?: string
          verified_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_ai_connections_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_capabilities: {
        Row: {
          capability: string
          created_at: string
          disabled_at: string | null
          disabled_by: string | null
          enabled: boolean
          enabled_at: string | null
          enabled_by: string | null
          id: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          capability: string
          created_at?: string
          disabled_at?: string | null
          disabled_by?: string | null
          enabled?: boolean
          enabled_at?: string | null
          enabled_by?: string | null
          id?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          capability?: string
          created_at?: string
          disabled_at?: string | null
          disabled_by?: string | null
          enabled?: boolean
          enabled_at?: string | null
          enabled_by?: string | null
          id?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_capabilities_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_ccss_credentials: {
        Row: {
          client_id: string
          created_at: string
          created_by: string | null
          environment: string
          id: string
          key_expiry: string | null
          key_fingerprint: string | null
          last_authenticated_at: string | null
          private_key_secret_id: string | null
          public_key_jwk: Json | null
          software_id: string
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          created_by?: string | null
          environment?: string
          id?: string
          key_expiry?: string | null
          key_fingerprint?: string | null
          last_authenticated_at?: string | null
          private_key_secret_id?: string | null
          public_key_jwk?: Json | null
          software_id: string
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          created_by?: string | null
          environment?: string
          id?: string
          key_expiry?: string | null
          key_fingerprint?: string | null
          last_authenticated_at?: string | null
          private_key_secret_id?: string | null
          public_key_jwk?: Json | null
          software_id?: string
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_ccss_credentials_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_group_members: {
        Row: {
          group_id: string
          invited_at: string
          invited_by: string | null
          responded_at: string | null
          responded_by: string | null
          status: string
          tenant_id: string
        }
        Insert: {
          group_id: string
          invited_at?: string
          invited_by?: string | null
          responded_at?: string | null
          responded_by?: string | null
          status?: string
          tenant_id: string
        }
        Update: {
          group_id?: string
          invited_at?: string
          invited_by?: string | null
          responded_at?: string | null
          responded_by?: string | null
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_group_members_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "tenant_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_group_members_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_groups: {
        Row: {
          created_at: string
          created_by: string | null
          id: string
          name: string
          owner_tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          owner_tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          owner_tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_groups_owner_tenant_id_fkey"
            columns: ["owner_tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_modules: {
        Row: {
          created_at: string
          id: string
          is_enabled: boolean
          module_id: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_enabled?: boolean
          module_id: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          id?: string
          is_enabled?: boolean
          module_id?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_modules_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_printer_settings: {
        Row: {
          created_at: string | null
          created_by: string | null
          display_name: string
          id: string
          is_default: boolean | null
          location: string | null
          notes: string | null
          orientation: string | null
          paper_size: string | null
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          created_by?: string | null
          display_name: string
          id?: string
          is_default?: boolean | null
          location?: string | null
          notes?: string | null
          orientation?: string | null
          paper_size?: string | null
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          created_by?: string | null
          display_name?: string
          id?: string
          is_default?: boolean | null
          location?: string | null
          notes?: string | null
          orientation?: string | null
          paper_size?: string | null
          tenant_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_printer_settings_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_printer_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_proda_credentials: {
        Row: {
          client_id: string
          created_at: string
          created_by: string | null
          device_expiry: string | null
          device_name: string
          environment: string
          id: string
          key_expiry: string | null
          key_fingerprint: string | null
          last_activated_at: string | null
          last_authenticated_at: string | null
          last_refreshed_at: string | null
          org_id: string
          private_key_secret_id: string | null
          public_key_jwk: Json | null
          status: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          created_by?: string | null
          device_expiry?: string | null
          device_name: string
          environment: string
          id?: string
          key_expiry?: string | null
          key_fingerprint?: string | null
          last_activated_at?: string | null
          last_authenticated_at?: string | null
          last_refreshed_at?: string | null
          org_id: string
          private_key_secret_id?: string | null
          public_key_jwk?: Json | null
          status?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          created_by?: string | null
          device_expiry?: string | null
          device_name?: string
          environment?: string
          id?: string
          key_expiry?: string | null
          key_fingerprint?: string | null
          last_activated_at?: string | null
          last_authenticated_at?: string | null
          last_refreshed_at?: string | null
          org_id?: string
          private_key_secret_id?: string | null
          public_key_jwk?: Json | null
          status?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_proda_credentials_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_registrations: {
        Row: {
          created_at: string
          id: string
          program: string
          register_match: Json | null
          registration_number: string | null
          status: string
          tenant_id: string
          umbrella_tenant_id: string | null
          updated_at: string
          verification_method: string | null
          verified_at: string | null
          verified_by: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          program: string
          register_match?: Json | null
          registration_number?: string | null
          status?: string
          tenant_id: string
          umbrella_tenant_id?: string | null
          updated_at?: string
          verification_method?: string | null
          verified_at?: string | null
          verified_by?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          program?: string
          register_match?: Json | null
          registration_number?: string | null
          status?: string
          tenant_id?: string
          umbrella_tenant_id?: string | null
          updated_at?: string
          verification_method?: string | null
          verified_at?: string | null
          verified_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_registrations_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_registrations_umbrella_tenant_id_fkey"
            columns: ["umbrella_tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_settings: {
        Row: {
          created_at: string
          id: string
          settings: Json
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          settings?: Json
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          settings?: Json
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_settings_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: true
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      tenants: {
        Row: {
          archived_at: string | null
          created_at: string
          currency_code: string | null
          deletion_requested_at: string | null
          deletion_requested_by: string | null
          id: string
          is_active: boolean
          is_platform: boolean
          locale: string | null
          max_modules: number
          name: string
          org_status: string
          plan: Database["public"]["Enums"]["subscription_plan"]
          retention_expires_at: string | null
          role_compliance_templates: Json | null
          slug: string
          timezone: string
          trial_ends_at: string | null
          trial_expired_at: string | null
          umbrella_fee_percent: number
          umbrella_fee_schedule: Json | null
          updated_at: string
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          currency_code?: string | null
          deletion_requested_at?: string | null
          deletion_requested_by?: string | null
          id?: string
          is_active?: boolean
          is_platform?: boolean
          locale?: string | null
          max_modules?: number
          name: string
          org_status?: string
          plan?: Database["public"]["Enums"]["subscription_plan"]
          retention_expires_at?: string | null
          role_compliance_templates?: Json | null
          slug: string
          timezone?: string
          trial_ends_at?: string | null
          trial_expired_at?: string | null
          umbrella_fee_percent?: number
          umbrella_fee_schedule?: Json | null
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          currency_code?: string | null
          deletion_requested_at?: string | null
          deletion_requested_by?: string | null
          id?: string
          is_active?: boolean
          is_platform?: boolean
          locale?: string | null
          max_modules?: number
          name?: string
          org_status?: string
          plan?: Database["public"]["Enums"]["subscription_plan"]
          retention_expires_at?: string | null
          role_compliance_templates?: Json | null
          slug?: string
          timezone?: string
          trial_ends_at?: string | null
          trial_expired_at?: string | null
          umbrella_fee_percent?: number
          umbrella_fee_schedule?: Json | null
          updated_at?: string
        }
        Relationships: []
      }
      thread_participants: {
        Row: {
          id: string
          joined_at: string
          last_read_at: string | null
          role: string
          thread_id: string
          user_id: string
        }
        Insert: {
          id?: string
          joined_at?: string
          last_read_at?: string | null
          role?: string
          thread_id: string
          user_id: string
        }
        Update: {
          id?: string
          joined_at?: string
          last_read_at?: string | null
          role?: string
          thread_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "thread_participants_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "message_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      tickets: {
        Row: {
          assigned_to: string | null
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          partner_id: string | null
          priority: Database["public"]["Enums"]["ticket_priority"]
          resolved_at: string | null
          status: Database["public"]["Enums"]["ticket_status"]
          subject: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          partner_id?: string | null
          priority?: Database["public"]["Enums"]["ticket_priority"]
          resolved_at?: string | null
          status?: Database["public"]["Enums"]["ticket_status"]
          subject: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          partner_id?: string | null
          priority?: Database["public"]["Enums"]["ticket_priority"]
          resolved_at?: string | null
          status?: Database["public"]["Enums"]["ticket_status"]
          subject?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "tickets_partner_id_fkey"
            columns: ["partner_id"]
            isOneToOne: false
            referencedRelation: "partners"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tickets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      timesheet_automation_log: {
        Row: {
          created_at: string
          employee_id: string
          id: string
          kind: string
          tenant_id: string
          week_start: string
        }
        Insert: {
          created_at?: string
          employee_id: string
          id?: string
          kind: string
          tenant_id: string
          week_start: string
        }
        Update: {
          created_at?: string
          employee_id?: string
          id?: string
          kind?: string
          tenant_id?: string
          week_start?: string
        }
        Relationships: []
      }
      timesheets: {
        Row: {
          created_at: string
          created_by: string | null
          date: string
          description: string | null
          employee_id: string | null
          hours: number
          id: string
          invoiced: boolean
          is_billable: boolean
          project_id: string | null
          task_id: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          date?: string
          description?: string | null
          employee_id?: string | null
          hours?: number
          id?: string
          invoiced?: boolean
          is_billable?: boolean
          project_id?: string | null
          task_id?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          date?: string
          description?: string | null
          employee_id?: string | null
          hours?: number
          id?: string
          invoiced?: boolean
          is_billable?: boolean
          project_id?: string | null
          task_id?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "timesheets_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "timesheets_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "timesheets_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "timesheets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      upload_scan_policy: {
        Row: {
          bucket: string
          enforce_from: string
          mode: string
          note: string | null
          updated_at: string
        }
        Insert: {
          bucket: string
          enforce_from?: string
          mode?: string
          note?: string | null
          updated_at?: string
        }
        Update: {
          bucket?: string
          enforce_from?: string
          mode?: string
          note?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      upload_scans: {
        Row: {
          bucket: string
          created_at: string
          declared_type: string | null
          detected_type: string | null
          path: string
          scan_detail: string | null
          scan_engine: string | null
          scan_status: Database["public"]["Enums"]["attachment_scan_status"]
          scanned_at: string | null
          sha256: string | null
          size_bytes: number | null
          submission_id: string | null
          tenant_id: string | null
        }
        Insert: {
          bucket: string
          created_at?: string
          declared_type?: string | null
          detected_type?: string | null
          path: string
          scan_detail?: string | null
          scan_engine?: string | null
          scan_status?: Database["public"]["Enums"]["attachment_scan_status"]
          scanned_at?: string | null
          sha256?: string | null
          size_bytes?: number | null
          submission_id?: string | null
          tenant_id?: string | null
        }
        Update: {
          bucket?: string
          created_at?: string
          declared_type?: string | null
          detected_type?: string | null
          path?: string
          scan_detail?: string | null
          scan_engine?: string | null
          scan_status?: Database["public"]["Enums"]["attachment_scan_status"]
          scanned_at?: string | null
          sha256?: string | null
          size_bytes?: number | null
          submission_id?: string | null
          tenant_id?: string | null
        }
        Relationships: []
      }
      user_presence: {
        Row: {
          id: string
          last_seen_at: string
          status: string
          tenant_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          id?: string
          last_seen_at?: string
          status?: string
          tenant_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          id?: string
          last_seen_at?: string
          status?: string
          tenant_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_presence_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Insert: {
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      usign_audit_events: {
        Row: {
          actor: string | null
          actor_ip: string | null
          created_at: string
          detail: Json | null
          envelope_id: string
          event_type: string
          id: string
          recipient_id: string | null
          tenant_id: string
        }
        Insert: {
          actor?: string | null
          actor_ip?: string | null
          created_at?: string
          detail?: Json | null
          envelope_id: string
          event_type: string
          id?: string
          recipient_id?: string | null
          tenant_id: string
        }
        Update: {
          actor?: string | null
          actor_ip?: string | null
          created_at?: string
          detail?: Json | null
          envelope_id?: string
          event_type?: string
          id?: string
          recipient_id?: string | null
          tenant_id?: string
        }
        Relationships: []
      }
      usign_envelopes: {
        Row: {
          business_entity_id: string | null
          certificate_path: string | null
          completed_at: string | null
          created_at: string
          created_by: string | null
          current_routing_order: number
          doc_type: string | null
          document_hash: string | null
          expires_at: string | null
          id: string
          routing_type: string
          seal_key_fingerprint: string | null
          seal_signature: string | null
          sealed_at: string | null
          sealed_document_path: string | null
          source_document_path: string | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          business_entity_id?: string | null
          certificate_path?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          current_routing_order?: number
          doc_type?: string | null
          document_hash?: string | null
          expires_at?: string | null
          id?: string
          routing_type?: string
          seal_key_fingerprint?: string | null
          seal_signature?: string | null
          sealed_at?: string | null
          sealed_document_path?: string | null
          source_document_path?: string | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          business_entity_id?: string | null
          certificate_path?: string | null
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          current_routing_order?: number
          doc_type?: string | null
          document_hash?: string | null
          expires_at?: string | null
          id?: string
          routing_type?: string
          seal_key_fingerprint?: string | null
          seal_signature?: string | null
          sealed_at?: string | null
          sealed_document_path?: string | null
          source_document_path?: string | null
          status?: string
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      usign_fields: {
        Row: {
          created_at: string
          envelope_id: string
          field_type: string
          height: number
          id: string
          page: number
          pos_x: number
          pos_y: number
          recipient_id: string
          required: boolean
          tenant_id: string
          value: string | null
          width: number
        }
        Insert: {
          created_at?: string
          envelope_id: string
          field_type: string
          height: number
          id?: string
          page?: number
          pos_x: number
          pos_y: number
          recipient_id: string
          required?: boolean
          tenant_id: string
          value?: string | null
          width: number
        }
        Update: {
          created_at?: string
          envelope_id?: string
          field_type?: string
          height?: number
          id?: string
          page?: number
          pos_x?: number
          pos_y?: number
          recipient_id?: string
          required?: boolean
          tenant_id?: string
          value?: string | null
          width?: number
        }
        Relationships: [
          {
            foreignKeyName: "usign_fields_envelope_id_fkey"
            columns: ["envelope_id"]
            isOneToOne: false
            referencedRelation: "usign_envelopes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "usign_fields_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "usign_recipients"
            referencedColumns: ["id"]
          },
        ]
      }
      usign_recipients: {
        Row: {
          access_code_hash: string | null
          access_token_hash: string | null
          auth_method: string
          created_at: string
          decline_reason: string | null
          email: string
          envelope_id: string
          id: string
          name: string
          recipient_role: string
          routing_order: number
          signed_at: string | null
          signed_ip: string | null
          status: string
          tenant_id: string
          token_expires_at: string | null
          viewed_at: string | null
        }
        Insert: {
          access_code_hash?: string | null
          access_token_hash?: string | null
          auth_method?: string
          created_at?: string
          decline_reason?: string | null
          email: string
          envelope_id: string
          id?: string
          name: string
          recipient_role?: string
          routing_order?: number
          signed_at?: string | null
          signed_ip?: string | null
          status?: string
          tenant_id: string
          token_expires_at?: string | null
          viewed_at?: string | null
        }
        Update: {
          access_code_hash?: string | null
          access_token_hash?: string | null
          auth_method?: string
          created_at?: string
          decline_reason?: string | null
          email?: string
          envelope_id?: string
          id?: string
          name?: string
          recipient_role?: string
          routing_order?: number
          signed_at?: string | null
          signed_ip?: string | null
          status?: string
          tenant_id?: string
          token_expires_at?: string | null
          viewed_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "usign_recipients_envelope_id_fkey"
            columns: ["envelope_id"]
            isOneToOne: false
            referencedRelation: "usign_envelopes"
            referencedColumns: ["id"]
          },
        ]
      }
      usign_signing_authority: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          key_fingerprint: string
          private_key_secret_id: string
          public_key_jwk: Json
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          key_fingerprint: string
          private_key_secret_id: string
          public_key_jwk: Json
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          key_fingerprint?: string
          private_key_secret_id?: string
          public_key_jwk?: Json
        }
        Relationships: []
      }
      vehicle_costs: {
        Row: {
          amount: number
          cost_type: string
          created_at: string
          created_by: string | null
          date: string
          description: string | null
          id: string
          odometer: number | null
          tenant_id: string
          vehicle_id: string
        }
        Insert: {
          amount?: number
          cost_type?: string
          created_at?: string
          created_by?: string | null
          date?: string
          description?: string | null
          id?: string
          odometer?: number | null
          tenant_id: string
          vehicle_id: string
        }
        Update: {
          amount?: number
          cost_type?: string
          created_at?: string
          created_by?: string | null
          date?: string
          description?: string | null
          id?: string
          odometer?: number | null
          tenant_id?: string
          vehicle_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "vehicle_costs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "vehicle_costs_vehicle_id_fkey"
            columns: ["vehicle_id"]
            isOneToOne: false
            referencedRelation: "vehicles"
            referencedColumns: ["id"]
          },
        ]
      }
      vehicles: {
        Row: {
          brand: string | null
          created_at: string
          driver_id: string | null
          fuel_type: string | null
          id: string
          license_plate: string | null
          model: string | null
          name: string
          notes: string | null
          odometer: number | null
          status: string
          tenant_id: string
          updated_at: string
          year: number | null
        }
        Insert: {
          brand?: string | null
          created_at?: string
          driver_id?: string | null
          fuel_type?: string | null
          id?: string
          license_plate?: string | null
          model?: string | null
          name: string
          notes?: string | null
          odometer?: number | null
          status?: string
          tenant_id: string
          updated_at?: string
          year?: number | null
        }
        Update: {
          brand?: string | null
          created_at?: string
          driver_id?: string | null
          fuel_type?: string | null
          id?: string
          license_plate?: string | null
          model?: string | null
          name?: string
          notes?: string | null
          odometer?: number | null
          status?: string
          tenant_id?: string
          updated_at?: string
          year?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "vehicles_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "vehicles_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      voice_notes: {
        Row: {
          audio_file_path: string | null
          client_id: string | null
          created_at: string
          duration_seconds: number | null
          id: string
          original_language: string | null
          original_text: string | null
          shift_id: string | null
          status: string
          tenant_id: string
          translated_text: string | null
          translation_language: string | null
          user_id: string
        }
        Insert: {
          audio_file_path?: string | null
          client_id?: string | null
          created_at?: string
          duration_seconds?: number | null
          id?: string
          original_language?: string | null
          original_text?: string | null
          shift_id?: string | null
          status?: string
          tenant_id: string
          translated_text?: string | null
          translation_language?: string | null
          user_id: string
        }
        Update: {
          audio_file_path?: string | null
          client_id?: string | null
          created_at?: string
          duration_seconds?: number | null
          id?: string
          original_language?: string | null
          original_text?: string | null
          shift_id?: string | null
          status?: string
          tenant_id?: string
          translated_text?: string | null
          translation_language?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "voice_notes_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_notes_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voice_notes_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      voip_calls: {
        Row: {
          answered_at: string | null
          call_type: string
          caller_id: string
          created_at: string
          duration_seconds: number | null
          ended_at: string | null
          id: string
          receiver_id: string | null
          recording_url: string | null
          started_at: string
          status: string
          tenant_id: string
          thread_id: string | null
        }
        Insert: {
          answered_at?: string | null
          call_type?: string
          caller_id: string
          created_at?: string
          duration_seconds?: number | null
          ended_at?: string | null
          id?: string
          receiver_id?: string | null
          recording_url?: string | null
          started_at?: string
          status?: string
          tenant_id: string
          thread_id?: string | null
        }
        Update: {
          answered_at?: string | null
          call_type?: string
          caller_id?: string
          created_at?: string
          duration_seconds?: number | null
          ended_at?: string | null
          id?: string
          receiver_id?: string | null
          recording_url?: string | null
          started_at?: string
          status?: string
          tenant_id?: string
          thread_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "voip_calls_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "voip_calls_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "message_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      warehouses: {
        Row: {
          created_at: string
          id: string
          is_active: boolean
          location: string | null
          name: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          is_active?: boolean
          location?: string | null
          name: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          is_active?: boolean
          location?: string | null
          name?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "warehouses_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      web_pages: {
        Row: {
          content: string | null
          created_at: string
          created_by: string | null
          id: string
          is_published: boolean
          meta_description: string | null
          slug: string
          sort_order: number | null
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          content?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          is_published?: boolean
          meta_description?: string | null
          slug: string
          sort_order?: number | null
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          content?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          is_published?: boolean
          meta_description?: string | null
          slug?: string
          sort_order?: number | null
          tenant_id?: string
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "web_pages_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_deliveries: {
        Row: {
          attempts: number
          created_at: string
          delivered_at: string | null
          endpoint_id: string
          event_type: string
          id: string
          last_error: string | null
          last_status_code: number | null
          next_attempt_at: string
          payload: Json
          status: string
          tenant_id: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          delivered_at?: string | null
          endpoint_id: string
          event_type: string
          id?: string
          last_error?: string | null
          last_status_code?: number | null
          next_attempt_at?: string
          payload: Json
          status?: string
          tenant_id: string
        }
        Update: {
          attempts?: number
          created_at?: string
          delivered_at?: string | null
          endpoint_id?: string
          event_type?: string
          id?: string
          last_error?: string | null
          last_status_code?: number | null
          next_attempt_at?: string
          payload?: Json
          status?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_deliveries_endpoint_id_fkey"
            columns: ["endpoint_id"]
            isOneToOne: false
            referencedRelation: "webhook_endpoints"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "webhook_deliveries_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_endpoints: {
        Row: {
          consecutive_failures: number
          created_at: string
          created_by: string | null
          disabled_reason: string | null
          events: string[]
          id: string
          is_active: boolean
          secret: string | null
          tenant_id: string
          updated_at: string
          url: string
        }
        Insert: {
          consecutive_failures?: number
          created_at?: string
          created_by?: string | null
          disabled_reason?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          secret?: string | null
          tenant_id: string
          updated_at?: string
          url: string
        }
        Update: {
          consecutive_failures?: number
          created_at?: string
          created_by?: string | null
          disabled_reason?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          secret?: string | null
          tenant_id?: string
          updated_at?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_endpoints_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_availability: {
        Row: {
          created_at: string
          day_of_week: number
          effective_from: string | null
          effective_until: string | null
          employee_id: string
          end_time: string
          id: string
          is_recurring: boolean | null
          start_time: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          day_of_week: number
          effective_from?: string | null
          effective_until?: string | null
          employee_id: string
          end_time: string
          id?: string
          is_recurring?: boolean | null
          start_time: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          day_of_week?: number
          effective_from?: string | null
          effective_until?: string | null
          employee_id?: string
          end_time?: string
          id?: string
          is_recurring?: boolean | null
          start_time?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_availability_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_availability_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_exclusions: {
        Row: {
          client_id: string
          created_at: string
          created_by: string | null
          employee_id: string
          id: string
          reason: string | null
          tenant_id: string
        }
        Insert: {
          client_id: string
          created_at?: string
          created_by?: string | null
          employee_id: string
          id?: string
          reason?: string | null
          tenant_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          created_by?: string | null
          employee_id?: string
          id?: string
          reason?: string | null
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_exclusions_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "clients"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_exclusions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_exclusions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_mobile_credentials: {
        Row: {
          employee_id: string
          failed_attempts: number
          id: string
          last_used_at: string | null
          locked_until: string | null
          pin_hash: string
          pin_set_at: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          employee_id: string
          failed_attempts?: number
          id?: string
          last_used_at?: string | null
          locked_until?: string | null
          pin_hash: string
          pin_set_at?: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          employee_id?: string
          failed_attempts?: number
          id?: string
          last_used_at?: string | null
          locked_until?: string | null
          pin_hash?: string
          pin_set_at?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_mobile_credentials_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: true
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_mobile_credentials_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_mobile_invites: {
        Row: {
          created_at: string
          created_by: string
          email_sent_to: string
          employee_id: string
          expires_at: string
          id: string
          invite_token: string
          tenant_id: string
          used_at: string | null
          used_ip: string | null
        }
        Insert: {
          created_at?: string
          created_by: string
          email_sent_to: string
          employee_id: string
          expires_at?: string
          id?: string
          invite_token: string
          tenant_id: string
          used_at?: string | null
          used_ip?: string | null
        }
        Update: {
          created_at?: string
          created_by?: string
          email_sent_to?: string
          employee_id?: string
          expires_at?: string
          id?: string
          invite_token?: string
          tenant_id?: string
          used_at?: string | null
          used_ip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "worker_mobile_invites_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_mobile_invites_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_mobile_pin_ip_attempts: {
        Row: {
          attempted_at: string
          employee_id: string | null
          id: number
          ip_address: string
          success: boolean
        }
        Insert: {
          attempted_at?: string
          employee_id?: string | null
          id?: never
          ip_address: string
          success?: boolean
        }
        Update: {
          attempted_at?: string
          employee_id?: string | null
          id?: never
          ip_address?: string
          success?: boolean
        }
        Relationships: []
      }
      worker_mobile_sessions: {
        Row: {
          device_info: Json | null
          employee_id: string
          expires_at: string
          id: string
          issued_at: string
          last_seen_at: string
          revoked_at: string | null
          session_token_hash: string
          tenant_id: string
        }
        Insert: {
          device_info?: Json | null
          employee_id: string
          expires_at?: string
          id?: string
          issued_at?: string
          last_seen_at?: string
          revoked_at?: string | null
          session_token_hash: string
          tenant_id: string
        }
        Update: {
          device_info?: Json | null
          employee_id?: string
          expires_at?: string
          id?: string
          issued_at?: string
          last_seen_at?: string
          revoked_at?: string | null
          session_token_hash?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_mobile_sessions_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_mobile_sessions_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_referrals: {
        Row: {
          address: string | null
          care_type: string | null
          contact: string | null
          created_at: string
          id: string
          name: string
          notes: string | null
          phone: string | null
          referral_type: string
          source: string
          status: string
          submitted_by: string
          tenant_id: string
        }
        Insert: {
          address?: string | null
          care_type?: string | null
          contact?: string | null
          created_at?: string
          id?: string
          name: string
          notes?: string | null
          phone?: string | null
          referral_type: string
          source?: string
          status?: string
          submitted_by: string
          tenant_id: string
        }
        Update: {
          address?: string | null
          care_type?: string | null
          contact?: string | null
          created_at?: string
          id?: string
          name?: string
          notes?: string | null
          phone?: string | null
          referral_type?: string
          source?: string
          status?: string
          submitted_by?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_referrals_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_support_tickets: {
        Row: {
          assigned_to: string | null
          category: string
          created_at: string
          description: string | null
          employee_id: string | null
          id: string
          priority: string
          resolution_notes: string | null
          resolved_at: string | null
          status: string
          subject: string
          submitted_by: string
          tenant_id: string
          updated_at: string
        }
        Insert: {
          assigned_to?: string | null
          category?: string
          created_at?: string
          description?: string | null
          employee_id?: string | null
          id?: string
          priority?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          status?: string
          subject: string
          submitted_by: string
          tenant_id: string
          updated_at?: string
        }
        Update: {
          assigned_to?: string | null
          category?: string
          created_at?: string
          description?: string | null
          employee_id?: string | null
          id?: string
          priority?: string
          resolution_notes?: string | null
          resolved_at?: string | null
          status?: string
          subject?: string
          submitted_by?: string
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_support_tickets_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "worker_support_tickets_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_timesheets: {
        Row: {
          created_at: string
          employee_id: string
          id: string
          line_count: number
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          submitted_at: string | null
          tenant_id: string
          total_hours: number
          updated_at: string
          week_start: string
        }
        Insert: {
          created_at?: string
          employee_id: string
          id?: string
          line_count?: number
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submitted_at?: string | null
          tenant_id: string
          total_hours?: number
          updated_at?: string
          week_start: string
        }
        Update: {
          created_at?: string
          employee_id?: string
          id?: string
          line_count?: number
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submitted_at?: string | null
          tenant_id?: string
          total_hours?: number
          updated_at?: string
          week_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_timesheets_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      worker_unavailability: {
        Row: {
          created_at: string
          day_of_week: number | null
          employee_id: string
          end_date: string | null
          end_time: string | null
          id: string
          is_recurring: boolean
          reason: string | null
          start_date: string | null
          start_time: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          day_of_week?: number | null
          employee_id: string
          end_date?: string | null
          end_time?: string | null
          id?: string
          is_recurring?: boolean
          reason?: string | null
          start_date?: string | null
          start_time?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          day_of_week?: number | null
          employee_id?: string
          end_date?: string | null
          end_time?: string | null
          id?: string
          is_recurring?: boolean
          reason?: string | null
          start_date?: string | null
          start_time?: string | null
          tenant_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "worker_unavailability_employee_id_fkey"
            columns: ["employee_id"]
            isOneToOne: false
            referencedRelation: "employees"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_actions: {
        Row: {
          action_config: Json
          action_order: number
          action_type: Database["public"]["Enums"]["workflow_action_type"]
          created_at: string
          id: string
          workflow_id: string
        }
        Insert: {
          action_config?: Json
          action_order?: number
          action_type: Database["public"]["Enums"]["workflow_action_type"]
          created_at?: string
          id?: string
          workflow_id: string
        }
        Update: {
          action_config?: Json
          action_order?: number
          action_type?: Database["public"]["Enums"]["workflow_action_type"]
          created_at?: string
          id?: string
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_actions_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      workflow_logs: {
        Row: {
          error_message: string | null
          executed_at: string
          id: string
          status: string
          tenant_id: string
          trigger_data: Json | null
          workflow_id: string
        }
        Insert: {
          error_message?: string | null
          executed_at?: string
          id?: string
          status?: string
          tenant_id: string
          trigger_data?: Json | null
          workflow_id: string
        }
        Update: {
          error_message?: string | null
          executed_at?: string
          id?: string
          status?: string
          tenant_id?: string
          trigger_data?: Json | null
          workflow_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflow_logs_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "workflow_logs_workflow_id_fkey"
            columns: ["workflow_id"]
            isOneToOne: false
            referencedRelation: "workflows"
            referencedColumns: ["id"]
          },
        ]
      }
      workflows: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          is_active: boolean
          name: string
          tenant_id: string
          trigger_config: Json
          trigger_type: Database["public"]["Enums"]["workflow_trigger"]
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          name: string
          tenant_id: string
          trigger_config?: Json
          trigger_type: Database["public"]["Enums"]["workflow_trigger"]
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          is_active?: boolean
          name?: string
          tenant_id?: string
          trigger_config?: Json
          trigger_type?: Database["public"]["Enums"]["workflow_trigger"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "workflows_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      v_system_health: {
        Row: {
          active_cron_jobs: number | null
          archived_events_24h: number | null
          checked_at: string | null
          dlq_unresolved: number | null
          failed_events_24h: number | null
          orphan_invoices: number | null
          pending_events_1h: number | null
          processed_events_1h: number | null
        }
        Relationships: []
      }
    }
    Functions: {
      _anon_definer_functions: {
        Args: never
        Returns: {
          proname: string
        }[]
      }
      _auditor_live_assignment: {
        Args: never
        Returns: {
          approved_at: string | null
          approved_by: string | null
          assigned_at: string
          assigned_by: string | null
          auditor_user_id: string
          confirmed_by: string | null
          created_at: string
          expires_at: string | null
          first_signed_in_at: string | null
          id: string
          result: string | null
          result_confirmed_at: string | null
          result_notes: string | null
          result_submitted_at: string | null
          result_submitted_by: string | null
          status: string
          tenant_id: string
        }
        SetofOptions: {
          from: "*"
          to: "auditor_assignments"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      _caller_delivery_entity: {
        Args: { _participant_id: string }
        Returns: string
      }
      _can_admin_tenant_auditors: {
        Args: { _tenant_id: string }
        Returns: boolean
      }
      _notify_tenant_managers: {
        Args: {
          _link: string
          _msg: string
          _tenant: string
          _title: string
          _type: string
        }
        Returns: number
      }
      _pcr_apply: {
        Args: {
          r: Database["public"]["Tables"]["profile_change_requests"]["Row"]
        }
        Returns: undefined
      }
      _pcr_mask_tail: { Args: { _v: string }; Returns: string }
      _pcr_notify: {
        Args: {
          p_msg: string
          p_tenant: string
          p_title: string
          p_type?: string
          p_user: string
        }
        Returns: undefined
      }
      _permissive_true_write_policies: {
        Args: never
        Returns: {
          cmd: string
          policyname: string
          tablename: string
        }[]
      }
      _pii_key: { Args: never; Returns: string }
      _pii_mask: { Args: { _v: string }; Returns: string }
      _provision_entity_worker: {
        Args: {
          _email: string
          _entity_id: string
          _full_name: string
          _user_id: string
          _worker_role: string
        }
        Returns: string
      }
      _raise_shift_alert: {
        Args: {
          _client: string
          _description: string
          _employee: string
          _severity: string
          _shift: string
          _tenant: string
          _title: string
          _type: string
        }
        Returns: boolean
      }
      _register_match: {
        Args: { _number: string; _program: string }
        Returns: Json
      }
      _rls_disabled_public_tables: {
        Args: never
        Returns: {
          tablename: string
        }[]
      }
      _so_notify: {
        Args: {
          p_link: string
          p_msg: string
          p_tenant: string
          p_title: string
          p_type: string
          p_user: string
        }
        Returns: undefined
      }
      _tables_missing_auditor_block: {
        Args: never
        Returns: {
          tablename: string
        }[]
      }
      accept_entity_worker_invitation: {
        Args: { _invitation_id: string }
        Returns: Json
      }
      accounting_connection_status: { Args: never; Returns: Json }
      acknowledge_fairness_alert: {
        Args: {
          _alert_id: string
          _ndis_notified?: boolean
          _resolution?: string
        }
        Returns: undefined
      }
      act_on_approval: {
        Args: { _action: string; _instance_id: string; _notes?: string }
        Returns: string
      }
      activate_roc_version: { Args: { _version: string }; Returns: Json }
      add_business_days: {
        Args: { _days: number; _from: string; _jurisdiction?: string }
        Returns: string
      }
      add_employee_qualification: {
        Args: {
          _employee_id: string
          _expiry_date?: string
          _issue_date?: string
          _issuing_state?: string
          _notes?: string
          _qualification_number?: string
          _qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
        }
        Returns: string
      }
      adjust_stock: {
        Args: {
          _created_by?: string
          _product_id: string
          _quantity: number
          _reference?: string
          _tenant_id: string
          _type: string
          _warehouse_id?: string
        }
        Returns: undefined
      }
      adm_privacy_paragraph: { Args: { _tenant: string }; Returns: string }
      adm_register_defaults: {
        Args: never
        Returns: {
          active: boolean
          decision_kind: string
          feature_key: string
          feature_label: string
          personal_information: string
        }[]
      }
      agent_record_error: { Args: { _agent_id: string }; Returns: Json }
      ai_connection_status: { Args: never; Returns: Json }
      ai_extraction_stats: { Args: { _flow: string }; Returns: Json }
      apply_award_rate_schedule: {
        Args: {
          p_broken_shift: number
          p_broken_shift_2br?: number
          p_effective_from: string
          p_effective_to: string
          p_rates: Json
          p_sleepover: number
        }
        Returns: Json
      }
      apply_due_profile_changes: { Args: never; Returns: number }
      approve_family_request: {
        Args: { _approve: boolean; _note?: string; _request_id: string }
        Returns: Json
      }
      approve_pending_care_plan: {
        Args: { _care_plan_id: string }
        Returns: Json
      }
      approve_pending_hcp_prices: { Args: { _ids: string[] }; Returns: number }
      archive_old_events: { Args: never; Returns: Json }
      atomic_rate_check: {
        Args: {
          _key: string
          _max_count?: number
          _tenant_id: string
          _window_seconds?: number
        }
        Returns: Json
      }
      attach_pm_intake_file: {
        Args: {
          _file_mime?: string
          _file_path: string
          _file_size_bytes?: number
          _intake_id: string
        }
        Returns: undefined
      }
      audit_entry_hash: {
        Args: {
          _action: string
          _at: string
          _entity_id: string
          _entity_type: string
          _new_data: Json
          _prev: string
          _tenant: string
        }
        Returns: string
      }
      auditor_begin_session: {
        Args: never
        Returns: {
          assignment_id: string
          effective_expires_at: string
          expired: boolean
          first_signed_in_at: string
          module_enabled: boolean
        }[]
      }
      auditor_mark_note_reviewed: {
        Args: { _note_id: string }
        Returns: undefined
      }
      auditor_submit_result: {
        Args: { _notes: string; _result: string }
        Returns: undefined
      }
      auditor_upsert_note: {
        Args: {
          _auditor_note: string
          _finding: string
          _note_id: string
          _section_key: string
          _target_id?: string
          _target_type?: string
        }
        Returns: string
      }
      authorize_shift: {
        Args: {
          _approve: boolean
          _note?: string
          _role: string
          _seen_item?: string
          _seen_total?: number
          _shift_id: string
        }
        Returns: Json
      }
      auto_validate_provider_registrations: { Args: never; Returns: Json }
      bill_completed_shift: {
        Args: { _actor?: string; _shift_id: string }
        Returns: Json
      }
      bill_unbilled_completed_shifts: {
        Args: { _limit?: number }
        Returns: Json
      }
      broadcast_shift_offer: {
        Args: {
          p_employee_ids: string[]
          p_expires_at?: string
          p_note?: string
          p_shift_id: string
        }
        Returns: Json
      }
      bump_webhook_failures: { Args: { _endpoint: string }; Returns: number }
      calculate_tenant_billing: { Args: { _tenant_id: string }; Returns: Json }
      can_roster_educator: {
        Args: { _employee_id: string; _shift_start: string }
        Returns: Json
      }
      can_see_field: {
        Args: { _entity: string; _field: string }
        Returns: boolean
      }
      cancel_pm_payment_batch: {
        Args: { _batch_id: string; _reason: string }
        Returns: undefined
      }
      cancel_profile_change: {
        Args: { p_id: string; p_reason?: string }
        Returns: Json
      }
      ccss_get_decrypted_private_key: {
        Args: { _credential_id: string }
        Returns: string
      }
      ccss_set_private_key: {
        Args: {
          _credential_id: string
          _key_fingerprint: string
          _pem: string
          _public_key_jwk: Json
        }
        Returns: undefined
      }
      check_billing_limit: { Args: { _tenant_id: string }; Returns: Json }
      check_public_rate_limit: {
        Args: {
          p_endpoint: string
          p_identifier: string
          p_max_per_minute?: number
        }
        Returns: boolean
      }
      childcare_room_ratio_status: {
        Args: { _date?: string; _room_id: string }
        Returns: Json
      }
      claim_auditor_access: { Args: never; Returns: string }
      claim_client_access: { Args: never; Returns: string }
      claim_family_access: { Args: never; Returns: string }
      claim_gates_for: {
        Args: { _tenant: string }
        Returns: {
          claim_window_days: number
          created_at: string
          price_cap_mode: string
          remittance_days_after_funder_payment: number
          require_attendance: boolean
          require_funder_payment_before_remittance: boolean
          tenant_id: string
          updated_at: string
          updated_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "claim_gate_config"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      classification_config_key: {
        Args: { _management_type: string; _program: string }
        Returns: string
      }
      classify_umbrella_fee_tier: {
        Args: { _description: string; _explicit: string; _item: string }
        Returns: string
      }
      cleanup_agent_memory: { Args: never; Returns: Json }
      clear_ai_connection: { Args: never; Returns: undefined }
      client_record_for_caller: { Args: { _client_id: string }; Returns: Json }
      client_safety_flags: { Args: { _client_id: string }; Returns: Json }
      clinical_source_rank: { Args: { _source: string }; Returns: number }
      close_approval_for_entity: {
        Args: { _entity_id: string; _entity_type: string; _status: string }
        Returns: number
      }
      close_healed_ops_exceptions: { Args: never; Returns: Json }
      complete_breach_assessment: {
        Args: {
          _breach_id: string
          _is_eligible: boolean
          _reasons: string
          _serious_harm_factors?: string
        }
        Returns: string
      }
      complete_manufacturing_order: {
        Args: { _order_id: string; _user_id: string }
        Returns: Json
      }
      compute_ccs_activity_band: { Args: { _hours: number }; Returns: string }
      compute_fairness_metrics: {
        Args: { _period_end?: string; _period_start?: string }
        Returns: Json
      }
      compute_intake_completeness: {
        Args: { _client_id: string }
        Returns: Json
      }
      confirm_sales_order: {
        Args: { _order_id: string; _user_id: string }
        Returns: Json
      }
      confirm_worker_mapping: {
        Args: { p_confirm: boolean; p_id: string }
        Returns: Json
      }
      contractor_on_hold: { Args: { _provider: string }; Returns: boolean }
      convert_pm_intake_to_invoice: {
        Args: {
          _due_date?: string
          _intake_id: string
          _invoice_date: string
          _invoice_number: string
          _matched_provider_id?: string
          _participant_id: string
          _provider_abn: string
          _provider_name: string
          _support_item_number?: string
          _tax_amount?: number
          _total: number
        }
        Returns: Json
      }
      convert_submission_to_client: {
        Args: { _submission_id: string }
        Returns: string
      }
      convert_submission_to_incident: {
        Args: {
          _client_id: string
          _incident_type: string
          _severity?: string
          _submission_id: string
        }
        Returns: string
      }
      create_api_client: {
        Args: { _name: string; _sandbox?: boolean; _scopes?: string[] }
        Returns: Json
      }
      create_pm_invoice_intake: {
        Args: {
          _entity_id: string
          _file_mime?: string
          _file_path?: string
          _file_size_bytes?: number
          _participant_id?: string
          _sender_email?: string
          _source?: string
        }
        Returns: string
      }
      create_pm_payment_batch: {
        Args: { _entity_id: string; _items: Json }
        Returns: Json
      }
      create_sc_recommendation: {
        Args: {
          _disclosure_shown?: boolean
          _excluded_options_note?: string
          _options: Json
          _options_reasoning: string
          _participant_id: string
          _service_category: string
          _service_type: string
        }
        Returns: string
      }
      create_shift_with_override: {
        Args: { _blocked_reasons: Json; _justification: string; _shift: Json }
        Returns: string
      }
      create_tenant_group: { Args: { _name: string }; Returns: string }
      current_user_is_auditor: { Args: never; Returns: boolean }
      cutover_tenant_to_award: { Args: { p_tenant: string }; Returns: Json }
      dashboard_stats: { Args: { _tenant_id: string }; Returns: Json }
      deactivate_mirror_client: {
        Args: { _own_tenant: string; _participant_id: string }
        Returns: undefined
      }
      dearmor: { Args: { "": string }; Returns: string }
      decide_service_change_request: {
        Args: {
          _approve: boolean
          _notes?: string
          _override_reason?: string
          _request_id: string
        }
        Returns: Json
      }
      decline_entity_worker_invitation: {
        Args: { _invitation_id: string }
        Returns: undefined
      }
      decrypt_care_plan_ndis: {
        Args: { _care_plan_id: string }
        Returns: string
      }
      decrypt_client_pii: {
        Args: { _client_id: string }
        Returns: {
          aged_care_number: string
          ndis_number: string
        }[]
      }
      decrypt_employee_bank: { Args: { _employee_id: string }; Returns: string }
      decrypt_entity_bank: { Args: { _entity_id: string }; Returns: string }
      decrypt_ndis_claim_ndis: { Args: { _claim_id: string }; Returns: string }
      delete_email: {
        Args: { message_id: number; queue_name: string }
        Returns: boolean
      }
      delete_employee_qualification: {
        Args: { _qualification_id: string }
        Returns: undefined
      }
      disengage_subcontractor: {
        Args: { _entity_id: string; _participant_id: string }
        Returns: Json
      }
      emit_ops_exception: {
        Args: {
          _actions?: Json
          _cause: string
          _deadline?: string
          _entities?: Json
          _group_key?: string
          _impact?: Json
          _rule_id?: string
          _rule_version?: number
          _severity: string
          _source_id: string
          _source_table: string
          _tenant: string
          _type: string
        }
        Returns: string
      }
      enable_upload_enforcement: {
        Args: { _bucket: string; _force?: boolean }
        Returns: string
      }
      encrypt_client_pii: {
        Args: {
          _aged_care_number: string
          _client_id: string
          _ndis_number: string
        }
        Returns: undefined
      }
      enqueue_email: {
        Args: { payload: Json; queue_name: string }
        Returns: number
      }
      enqueue_webhook_event: {
        Args: { _event: string; _payload: Json; _tenant: string }
        Returns: number
      }
      ensure_mirror_client: {
        Args: { _own_tenant: string; _participant_id: string }
        Returns: string
      }
      ensure_pm_invoice_review: {
        Args: { _invoice_id: string }
        Returns: string
      }
      ensure_provider_link: { Args: { _entity_id: string }; Returns: string }
      escalate_overdue_approvals: { Args: never; Returns: number }
      escalate_regulatory_deadlines: { Args: never; Returns: Json }
      evaluate_change_request_gates: {
        Args: { _request_id: string }
        Returns: Json
      }
      evaluate_system_health: { Args: { _tenant_id: string }; Returns: Json }
      expire_stale_shift_offers: { Args: never; Returns: Json }
      expire_trials: { Args: never; Returns: number }
      family_portal_update_health_record: {
        Args: { _enrolment_id: string; _patch: Json; _token: string }
        Returns: Json
      }
      family_portal_user_from_token: {
        Args: { _token: string }
        Returns: {
          client_id: string
          guardian_id: string
          tenant_id: string
          user_id: string
        }[]
      }
      feedback_submission_resolve: {
        Args: { _id: string; _status: string }
        Returns: undefined
      }
      file_belongs_to_my_tenant: { Args: { _name: string }; Returns: boolean }
      form_submission_transition: {
        Args: { _new_status: string; _note?: string; _submission_id: string }
        Returns: undefined
      }
      funding_period_status: {
        Args: { _care_plan_id: string; _on?: string }
        Returns: Json
      }
      funding_periods_at_risk: { Args: { _on?: string }; Returns: Json }
      gen_random_uuid: { Args: never; Returns: string }
      gen_salt: { Args: { "": string }; Returns: string }
      generate_billing_snapshot: {
        Args: { _period_end: string; _period_start: string; _tenant_id: string }
        Returns: Json
      }
      generate_care_alerts: { Args: never; Returns: Json }
      generate_funding_periods: {
        Args: { _cadence?: string; _care_plan: string }
        Returns: Json
      }
      get_ai_connection_secret: { Args: { _tenant_id: string }; Returns: Json }
      get_claiming_context: { Args: { _program: string }; Returns: Json }
      get_conflict_disclosure_register: {
        Args: { _limit?: number; _participant_id?: string }
        Returns: {
          acknowledged_at: string
          acknowledged_via: string
          context_ref: string
          created_by_name: string
          disclosure_id: string
          disclosure_text: string
          disclosure_type: string
          participant_id: string
          participant_name: string
          provider_affiliated: boolean
          provider_id: string
          provider_name: string
          shown_at: string
        }[]
      }
      get_entity_caseload_utilisation: {
        Args: never
        Returns: {
          buckets: Json
          care_plan_id: string
          engaged_since: string
          entity_id: string
          entity_name: string
          management_type: string
          participant_id: string
          participant_name: string
          plan_end_date: string
          plan_start_date: string
          plan_status: string
          plan_total_budget: number
          service_kind: string
        }[]
      }
      get_entity_family_requests: {
        Args: never
        Returns: {
          client_id: string
          family_name: string
          id: string
          participant_name: string
          relationship: string
          requested_at: string
        }[]
      }
      get_entity_participant_budget: {
        Args: { _participant_id: string }
        Returns: {
          allocated: number
          bucket_id: string
          category_code: string
          category_name: string
          committed: number
          remaining: number
          spent: number
        }[]
      }
      get_entity_participant_detail: {
        Args: { _participant_id: string }
        Returns: {
          participant_id: string
          participant_name: string
          plan_end: string
          plan_start: string
          plan_status: string
          plan_type: string
          service_kind: string
          total_budget: number
          upcoming_shifts: number
        }[]
      }
      get_entity_participants: {
        Args: never
        Returns: {
          engaged_since: string
          entity_id: string
          entity_name: string
          participant_id: string
          participant_name: string
          service_kind: string
        }[]
      }
      get_entity_worker_invitations: {
        Args: { _entity_id: string }
        Returns: {
          email: string
          expires_at: string
          full_name: string
          id: string
          invited_at: string
          status: string
          worker_role: string
        }[]
      }
      get_fairness_overview: {
        Args: never
        Returns: {
          acknowledged_at: string
          affiliated_value: number
          alert_id: string
          alert_message: string
          alert_severity: string
          alert_threshold: number
          breached: boolean
          computed_at: string
          delta_pct: number
          market_baseline_value: number
          metric_id: string
          metric_name: string
          ndis_notified: boolean
          non_affiliated_value: number
          period_end: string
          period_start: string
          resolution: string
          sample_size_affiliated: number
          sample_size_non_affiliated: number
          tenant_id: string
        }[]
      }
      get_income_statement: { Args: { _fy_year: number }; Returns: Json }
      get_my_coordination_billing: {
        Args: never
        Returns: {
          coordinator_name: string
          created_at: string
          description: string
          duration_minutes: number
          entity_id: string
          entry_id: string
          invoice_id: string
          invoice_number: string
          invoice_status: string
          participant_id: string
          participant_name: string
          status: string
          support_item_number: string
          total_amount: number
          unit_price: number
        }[]
      }
      get_my_entities: {
        Args: never
        Returns: {
          entity_id: string
          entity_type: string
          legal_name: string
          member_role: string
          status: string
          trading_name: string
        }[]
      }
      get_my_entity_profile: {
        Args: never
        Returns: {
          abn: string
          active_participants: number
          bank_details_on_file: boolean
          can_edit: boolean
          contact_email: string
          entity_id: string
          entity_type: string
          has_own_workspace: boolean
          legal_name: string
          member_role: string
          ndis_registration_id: string
          onboarding_status: string
          registered_address: string
          status: string
          team_members: number
          trading_name: string
          umbrella_tenant_name: string
        }[]
      }
      get_my_onboarding: { Args: { _entity_id?: string }; Returns: Json }
      get_my_participant_submissions: { Args: never; Returns: Json }
      get_my_payslips: {
        Args: never
        Returns: {
          approved_at: string
          gross_pay: number
          id: string
          net_pay: number
          period_end: string
          period_start: string
          run_status: string
          super_amount: number
          tax_amount: number
          total_hours: number
        }[]
      }
      get_my_provider_choices: {
        Args: never
        Returns: {
          affiliated_options_count: number
          coordinator_entity: string
          created_at: string
          disclosure_shown: boolean
          options: Json
          options_reasoning: string
          recommendation_id: string
          selected_at: string
          selected_provider_id: string
          selection_method: string
          service_category: string
          service_type: string
        }[]
      }
      get_my_sc_recommendations: {
        Args: never
        Returns: {
          affiliated_options_count: number
          ai_quality_score: number
          ai_quality_verdict: string
          created_at: string
          disclosure_shown: boolean
          options: Json
          options_count: number
          options_reasoning: string
          participant_id: string
          participant_name: string
          recommendation_id: string
          selected_affiliated: boolean
          selected_at: string
          selected_provider_id: string
          selected_provider_name: string
          selection_method: string
          service_category: string
          service_type: string
        }[]
      }
      get_my_subcontractor_claims: {
        Args: never
        Returns: {
          created_at: string
          gross_amount: number
          hours: number
          id: string
          participant_name: string
          remittance_amount: number
          remittance_status: string
          service_type: string
          shift_date: string
          status: string
        }[]
      }
      get_my_team: {
        Args: never
        Returns: {
          active: boolean
          email: string
          entity_id: string
          entity_type: string
          name: string
          onboarding: string
          ref_id: string
          role: string
          worker_kind: string
        }[]
      }
      get_my_worker_invitations: {
        Args: never
        Returns: {
          entity_id: string
          entity_name: string
          entity_type: string
          expires_at: string
          id: string
          invited_at: string
          worker_role: string
        }[]
      }
      get_participant_care_log: {
        Args: { _participant_id: string }
        Returns: Json
      }
      get_participant_plan_statement: {
        Args: { _from?: string; _participant_id: string; _to?: string }
        Returns: Json
      }
      get_participant_submissions: {
        Args: { _client_id: string }
        Returns: Json
      }
      get_pending_remittances: {
        Args: never
        Returns: {
          created_at: string
          fee_tier: string
          gross_amount: number
          id: string
          participant_name: string
          platform_fee_amount: number
          platform_fee_pct: number
          remittance_amount: number
          subcontractor_name: string
        }[]
      }
      get_pm_intake_queue: {
        Args: { _entity_id?: string }
        Returns: {
          created_at: string
          due_date: string
          extraction_error: string
          extraction_status: string
          file_mime: string
          file_path: string
          id: string
          invoice_date: string
          invoice_id: string
          invoice_number: string
          matched_provider_id: string
          participant_id: string
          participant_name: string
          provider_abn: string
          provider_name: string
          rejected_reason: string
          scan_status: string
          source: string
          status: string
          support_item_number: string
          tax_amount: number
          total: number
        }[]
      }
      get_pm_invoice_queue: {
        Args: never
        Returns: {
          created_at: string
          decision: string
          invoice_id: string
          invoice_number: string
          invoice_total: number
          participant_name: string
          provider_affiliated: boolean
          provider_name: string
          review_id: string
        }[]
      }
      get_pm_payable_invoices: {
        Args: { _entity_id: string }
        Returns: {
          approved_at: string
          due_date: string
          invoice_date: string
          invoice_id: string
          invoice_number: string
          participant_id: string
          participant_name: string
          provider_abn: string
          provider_affiliated: boolean
          provider_id: string
          provider_name: string
          suggested_bucket_id: string
          suggested_bucket_name: string
          total: number
        }[]
      }
      get_pm_payment_batch_items: {
        Args: { _batch_id: string }
        Returns: {
          amount: number
          budget_category: string
          invoice_id: string
          invoice_number: string
          participant_name: string
          participant_reference: string
          provider_abn: string
          provider_name: string
        }[]
      }
      get_pm_payment_batches: {
        Args: { _entity_id: string }
        Returns: {
          batch_number: string
          created_at: string
          id: string
          item_count: number
          lines_without_budget_category: number
          paid_at: string
          payment_reference: string
          status: string
          total_amount: number
        }[]
      }
      get_public_knowledge_article: {
        Args: { _slug: string }
        Returns: {
          article_schema: Json
          breadcrumb_schema: Json
          category: string
          content_html: string
          excerpt: string
          faq_schema: Json
          hero_image_alt: string
          key_takeaways: Json
          local_business_schema: Json
          meta_description: string
          published_at: string
          reading_time_min: number
          seo_title: string
          slug: string
          table_of_contents: Json
          title: string
          url_path: string
        }[]
      }
      get_qualification_document_path: {
        Args: { _qualification_id: string }
        Returns: {
          document_url: string
          expires_at: string
        }[]
      }
      get_sc_audit_queue: {
        Args: { _include_reviewed?: boolean }
        Returns: {
          affiliated_options_count: number
          ai_quality_verdict: string
          audit_finding: string
          audit_note: string
          audit_reviewed_at: string
          created_at: string
          disclosure_shown: boolean
          entity_name: string
          options_count: number
          options_reasoning: string
          participant_id: string
          participant_name: string
          recommendation_id: string
          reviewed_by_name: string
          risk_reason: string
          selected_affiliated: boolean
          selected_provider_name: string
          selection_method: string
          service_type: string
        }[]
      }
      get_shifts_awaiting_authorization: {
        Args: never
        Returns: {
          authorization_status: string
          client_name: string
          coordinator_done: boolean
          employee_name: string
          end_time: string
          hours: number
          provider_done: boolean
          provider_name: string
          shift_date: string
          shift_id: string
          start_time: string
          status: string
          subcontractor_liability: boolean
          support_item_name: string
          support_item_number: string
          total: number
          unit: string
          unit_price: number
        }[]
      }
      get_subcontractor_review_claims: {
        Args: never
        Returns: {
          approved_gross: number
          approved_item: string
          blocked_reason: string
          coordinator_done: boolean
          created_at: string
          delivery_model: string
          entity_id: string
          entity_legal_name: string
          entity_trading_name: string
          est_amount: number
          hours: number
          id: string
          is_complex: boolean
          item_changed: boolean
          next_leg_for_me: string
          participant_id: string
          participant_name: string
          prtcas_done: boolean
          service_type: string
          shift_amount: number
          shift_date: string
          signed_by_me: string
          status: string
        }[]
      }
      get_tenant_plan: { Args: { _tenant_id: string }; Returns: Json }
      get_usage_summary: {
        Args: { _tenant_id: string }
        Returns: {
          action_count: number
          agent_id: string
          total_cost: number
        }[]
      }
      get_user_tenant_id: { Args: { _user_id: string }; Returns: string }
      global_search: {
        Args: { _limit?: number; _q: string }
        Returns: {
          id: string
          kind: string
          route: string
          subtitle: string
          title: string
        }[]
      }
      grant_client_consent: {
        Args: {
          _client_id: string
          _consent_text_version?: string
          _consent_type: string
          _evidence_ref?: string
          _expires_at?: string
          _purpose?: string
          _scope?: string[]
          _share_with_entity_id?: string
          _share_with_kind?: string
          _share_with_name?: string
          _source?: string
          _supersedes?: string
        }
        Returns: string
      }
      grant_user_role: {
        Args: {
          _reason?: string
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: Json
      }
      group_rollup: {
        Args: { _from?: string; _group_id: string; _to?: string }
        Returns: Json
      }
      group_shared_metrics: { Args: never; Returns: Json }
      has_active_consent: {
        Args: {
          _client_id: string
          _consent_type: string
          _scope_item?: string
          _share_with_entity_id?: string
          _share_with_kind?: string
        }
        Returns: boolean
      }
      has_compliance_doc_access: {
        Args: { _doc_id: string; _email: string }
        Returns: boolean
      }
      has_participant_consent: {
        Args: { _client_id: string }
        Returns: boolean
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      holiday_coverage_gaps: {
        Args: { _year?: number }
        Returns: {
          holidays: number
          jurisdiction: string
          yr: number
        }[]
      }
      incident_notification_due: {
        Args: {
          _priority: number
          _program: string
          _reported_at: string
          _tenant: string
        }
        Returns: string
      }
      increment_usage: {
        Args: { _cost: number; _tenant_id: string }
        Returns: Json
      }
      invite_tenant_to_group: {
        Args: { _group_id: string; _tenant_slug: string }
        Returns: Json
      }
      is_childcare_manager: { Args: { _user_id: string }; Returns: boolean }
      is_my_client: { Args: { _client_id: string }; Returns: boolean }
      is_provider_affiliated: {
        Args: { _provider_id: string }
        Returns: boolean
      }
      is_registered_provider_admin: {
        Args: { _uid?: string }
        Returns: boolean
      }
      is_reportable_incident: {
        Args: { _severity: string; _type: string }
        Returns: boolean
      }
      is_tenant_staff: { Args: { _uid: string }; Returns: boolean }
      is_valid_abn: { Args: { _abn: string }; Returns: boolean }
      issue_api_token: {
        Args: { _client_id: string; _client_secret: string }
        Returns: Json
      }
      leave_tenant_group: { Args: { _group_id: string }; Returns: undefined }
      link_my_employee_record: { Args: never; Returns: string }
      list_employee_qualifications: {
        Args: { _employee_id: string }
        Returns: {
          created_at: string
          days_until_expiry: number
          document_url: string
          expiry_date: string
          id: string
          is_expired: boolean
          issue_date: string
          issuing_state: string
          notes: string
          qualification_number: string
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
        }[]
      }
      list_employee_qualifications_for_auditor: {
        Args: { _employee_id: string }
        Returns: {
          created_at: string
          days_until_expiry: number
          document_url: string
          expiry_date: string
          id: string
          is_expired: boolean
          issue_date: string
          issuing_state: string
          notes: string
          qualification_number: string
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
        }[]
      }
      list_participant_subcontractors: {
        Args: { _participant_id?: string }
        Returns: {
          entity_id: string
          kind: string
          name: string
          since: string
          source: string
        }[]
      }
      list_pending_tenant_registrations: {
        Args: never
        Returns: {
          declared_at: string
          program: string
          register_match: Json
          registration_number: string
          tenant_id: string
          tenant_name: string
        }[]
      }
      list_public_knowledge_articles: {
        Args: { _category?: string; _limit?: number; _q?: string }
        Returns: {
          category: string
          excerpt: string
          hero_image_alt: string
          meta_description: string
          published_at: string
          reading_time_min: number
          seo_title: string
          slug: string
          title: string
        }[]
      }
      list_selectable_providers: {
        Args: never
        Returns: {
          affiliated: boolean
          entity_name: string
          provider_id: string
        }[]
      }
      list_tenant_employees_for_auditor: {
        Args: { _tenant_id: string }
        Returns: {
          compliance_grace_until: string
          email: string
          full_name: string
          id: string
          is_active: boolean
          schads_employment_type: string
          schads_level: number
        }[]
      }
      load_sah_classification_budget: {
        Args: {
          _care_management_pct?: number
          _classification: number
          _effective_from: string
          _quarterly_budget: number
        }
        Returns: undefined
      }
      location_rollup: { Args: { _from?: string; _to?: string }; Returns: Json }
      lodge_privacy_complaint: {
        Args: {
          _acting_for_individual?: boolean
          _complainant_email?: string
          _complainant_name?: string
          _complainant_phone?: string
          _desired_outcome?: string
          _information_involved?: string
          _is_anonymous?: boolean
          _occurred_on?: string
          _tenant_id: string
          _what_happened: string
        }
        Returns: string
      }
      log_participant_note: {
        Args: { _content: string; _note_type?: string; _participant_id: string }
        Returns: string
      }
      lookup_provider_registration: {
        Args: { _number: string; _program: string }
        Returns: Json
      }
      map_atsi_status: { Args: { _raw: string }; Returns: string }
      mark_overdue_regulatory_notifications: { Args: never; Returns: number }
      mark_pm_payment_batch_paid: {
        Args: { _batch_id: string; _paid_at?: string; _reference: string }
        Returns: Json
      }
      mark_remittance_paid: {
        Args: { _remittance_id: string }
        Returns: string
      }
      match_clients_by_pii: {
        Args: { _aged: string; _ndis: string }
        Returns: {
          address: string
          date_of_birth: string
          id: string
          name: string
          segment: string
          tenant_id: string
        }[]
      }
      match_user_by_email: {
        Args: { _email: string; _tenant_id: string }
        Returns: string
      }
      migration_find_duplicate: {
        Args: { _candidate: Json; _entity: string; _tenant_id: string }
        Returns: {
          match_id: string
          match_type: string
        }[]
      }
      migration_resolve_client: {
        Args: { _client_name: string; _tenant_id: string }
        Returns: {
          client_id: string
          match_count: number
        }[]
      }
      module_entitled_for_tenant: {
        Args: { _module_id: string; _tenant_id: string }
        Returns: boolean
      }
      move_to_dlq: {
        Args: {
          dlq_name: string
          message_id: number
          payload: Json
          source_queue: string
        }
        Returns: number
      }
      my_employee_id: { Args: never; Returns: string }
      my_pending_approvals: {
        Args: never
        Returns: {
          approver_role: string
          created_at: string
          current_step: number
          entity_id: string
          entity_type: string
          history: Json
          id: string
          sla_deadline: string
          step_label: string
          subject: string
        }[]
      }
      ndis_admin_allocate: {
        Args: { _by: string; _participant_id: string; _provider_id: string }
        Returns: Json
      }
      ndis_admin_create_provider: {
        Args: {
          _abn: string
          _entity_name: string
          _kind: "subcontractor" | "marketplace" | "external"
          _supplier_type: "organisation" | "sole_trader"
        }
        Returns: string
      }
      ndis_admin_end_allocation: {
        Args: { _allocation_id: string }
        Returns: Json
      }
      ndis_admin_link_user: {
        Args: { _email: string; _provider_id: string }
        Returns: Json
      }
      ndis_admin_overview: { Args: never; Returns: Json }
      ndis_contractor_oversight: {
        Args: never
        Returns: {
          active_participants: number
          blocking_compliance_gaps: number
          entity_name: string
          liability_shifts: number
          open_incidents: number
          provider_id: string
          shifts_30d: number
          shifts_missing_notes_30d: number
          status: string
          worker_count: number
        }[]
      }
      ndis_item_bucket_code: { Args: { _item: string }; Returns: string }
      ndis_item_unit: { Args: { _item: string; _on?: string }; Returns: string }
      ndis_price_cap: {
        Args: {
          _geography: string
          _item_number: string
          _service_date: string
        }
        Returns: number
      }
      ndis_provider_portal_data: { Args: { _user_id: string }; Returns: Json }
      next_invoice_number: {
        Args: { _prefix: string; _tenant: string }
        Returns: string
      }
      notify_managers_of_audit: {
        Args: { _audit_result_id: string }
        Returns: number
      }
      notify_tenant_managers: {
        Args: {
          _link?: string
          _message: string
          _title: string
          _type?: string
        }
        Returns: number
      }
      nudge_undeclared_registrations: {
        Args: { _program?: string }
        Returns: number
      }
      ops_policy_rule_for: {
        Args: { _rule: string; _tenant: string }
        Returns: {
          created_at: string
          enabled: boolean
          params: Json
          rule_id: string
          tenant_id: string
          updated_at: string
          updated_by: string | null
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "ops_policy_rules"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      pgp_armor_headers: {
        Args: { "": string }
        Returns: Record<string, unknown>[]
      }
      plan_default_modules: { Args: { _plan: string }; Returns: string[] }
      plan_max_modules: { Args: { _plan: string }; Returns: number }
      portal_user_tenant: { Args: { _uid: string }; Returns: string }
      privacy_obligations_due: {
        Args: { _tenant?: string }
        Returns: {
          days_remaining: number
          due_at: string
          id: string
          kind: string
          overdue: boolean
          reference: string
          what: string
        }[]
      }
      process_pending_events: { Args: never; Returns: Json }
      process_subcontractor_document_expiries: {
        Args: never
        Returns: undefined
      }
      proda_get_decrypted_private_key: {
        Args: { _credential_id: string }
        Returns: string
      }
      proda_set_private_key: {
        Args: {
          _credential_id: string
          _key_fingerprint: string
          _pem: string
          _public_key_jwk: Json
        }
        Returns: undefined
      }
      provider_respond_audit_note: {
        Args: { _note_id: string; _response: string; _response_status: string }
        Returns: undefined
      }
      provision_sah_quarter_budget: {
        Args: {
          _classification: number
          _client_id: string
          _quarter_start: string
        }
        Returns: Json
      }
      provision_subcontractor_workspace: {
        Args: { _entity_id: string }
        Returns: string
      }
      prtcas_confirm_audit_result: {
        Args: { _assignment_id: string }
        Returns: undefined
      }
      prtcas_list_auditable_tenants: {
        Args: never
        Returns: {
          id: string
          name: string
        }[]
      }
      prtcas_list_auditor_assignments: {
        Args: never
        Returns: {
          assigned_at: string
          auditor_email: string
          auditor_name: string
          auditor_user_id: string
          id: string
          result: string
          result_confirmed_at: string
          result_notes: string
          result_submitted_at: string
          status: string
          tenant_id: string
          tenant_name: string
        }[]
      }
      prtcas_revoke_auditor: {
        Args: { _assignment_id: string }
        Returns: undefined
      }
      prune_error_logs: { Args: never; Returns: undefined }
      read_email_batch: {
        Args: { batch_size: number; queue_name: string; vt: number }
        Returns: {
          message: Json
          msg_id: number
          read_ct: number
        }[]
      }
      receive_purchase_order: {
        Args: { _order_id: string; _user_id: string }
        Returns: Json
      }
      recompute_entity_onboarding: {
        Args: { _entity_id: string }
        Returns: undefined
      }
      record_ai_connection_check: {
        Args: { _error?: string; _ok: boolean; _tenant_id: string }
        Returns: undefined
      }
      record_ai_extraction_feedback: {
        Args: {
          _action: string
          _care_plan_id?: string
          _confidence?: number
          _flow: string
          _notes?: string
        }
        Returns: string
      }
      record_ai_field_review: {
        Args: {
          _confidence?: number
          _fields: Json
          _flow: string
          _notes?: string
          _ref_id: string
        }
        Returns: Json
      }
      record_conflict_disclosure: {
        Args: {
          _acknowledged_via?: string
          _context_ref?: string
          _disclosure_text: string
          _disclosure_type: string
          _participant_id: string
          _provider_id?: string
        }
        Returns: string
      }
      record_contractor_fault: {
        Args: {
          _detail?: string
          _employee?: string
          _provider: string
          _shift?: string
          _tenant: string
          _type: string
        }
        Returns: string
      }
      record_funder_payment: {
        Args: { _paid_at?: string; _remittance_id: string }
        Returns: string
      }
      record_onboarding_review: {
        Args: { _decision: string; _entity_id: string; _notes?: string }
        Returns: undefined
      }
      record_participant_provider_choice: {
        Args: {
          _method?: string
          _provider_id: string
          _recommendation_id: string
        }
        Returns: undefined
      }
      record_pm_invoice_decision: {
        Args: { _decision: string; _invoice_id: string; _reasoning?: string }
        Returns: undefined
      }
      record_sc_audit_finding: {
        Args: { _finding: string; _note?: string; _recommendation_id: string }
        Returns: undefined
      }
      record_sc_reasoning_feedback: {
        Args: { _action: string; _notes?: string; _recommendation_id: string }
        Returns: undefined
      }
      record_screening_verification: {
        Args: {
          _application_number?: string
          _check_number?: string
          _employee: string
          _expiry?: string
          _notes?: string
          _outcome?: string
          _risk_assessed_role?: string
          _state: string
        }
        Returns: string
      }
      redeliver_webhook: { Args: { _delivery: string }; Returns: Json }
      registration_workflow_status: { Args: never; Returns: Json }
      reject_pending_care_plan: {
        Args: { _care_plan_id: string; _notes: string }
        Returns: undefined
      }
      reject_pending_hcp_prices: {
        Args: { _ids: string[]; _notes: string }
        Returns: number
      }
      reject_pm_invoice_intake: {
        Args: { _intake_id: string; _reason: string }
        Returns: undefined
      }
      release_contractor_faults: {
        Args: { _note?: string; _provider: string }
        Returns: number
      }
      release_quarantined_upload: {
        Args: { _bucket: string; _path: string }
        Returns: undefined
      }
      request_leave: {
        Args: { _end: string; _reason?: string; _start: string; _type: string }
        Returns: Json
      }
      request_service_change: {
        Args: {
          _care_plan_id?: string
          _category_code?: string
          _client_id: string
          _current_value?: string
          _estimated_cost?: number
          _estimated_period?: string
          _rationale?: string
          _request_type: string
          _requested_value: string
          _requester_relationship?: string
          _support_category?: string
          _urgency?: string
        }
        Returns: string
      }
      require_final_report: {
        Args: { _notification_id: string }
        Returns: string
      }
      resolve_api_token: { Args: { _token: string }; Returns: Json }
      resolve_client_by_ndis: { Args: { _ndis: string }; Returns: string }
      resolve_engagement_classification: {
        Args: { _as_of?: string; _care_plan_id: string }
        Returns: {
          care_plan_id: string
          client_id: string
          config_key: string
          created_at: string
          created_by: string | null
          effective_from: string
          effective_to: string | null
          hcp_level: number | null
          id: string
          management_type: string | null
          program: string
          reason: string | null
          sah_classification: number | null
          status: string
          support_coordination_level: number | null
          tenant_id: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "engagement_classifications"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      resolve_engagement_config: {
        Args: { _as_of?: string; _care_plan_id: string }
        Returns: Json
      }
      resolve_invoice_participant: {
        Args: { _invoice_id: string }
        Returns: string
      }
      resolve_invoice_provider: {
        Args: { _invoice_id: string }
        Returns: string
      }
      resolve_ops_exception: {
        Args: { _action: string; _exception: string; _note?: string }
        Returns: Json
      }
      resolve_ops_exception_group: {
        Args: { _action: string; _group_key: string; _note?: string }
        Returns: Json
      }
      resolve_shift_engagement: { Args: { _shift_id: string }; Returns: Json }
      respond_shift_offer: {
        Args: { p_accept: boolean; p_offer_id: string }
        Returns: Json
      }
      respond_to_group_invite: {
        Args: { _accept: boolean; _group_id: string }
        Returns: Json
      }
      review_leave: {
        Args: { _approve: boolean; _leave_id: string; _note?: string }
        Returns: Json
      }
      review_profile_change: {
        Args: { p_approve: boolean; p_id: string; p_note?: string }
        Returns: Json
      }
      review_subcontractor_claim: {
        Args: {
          _claim_id: string
          _decision: string
          _fee_pct?: number
          _fee_tier?: string
          _gross?: number
          _note?: string
          _seen_item?: string
        }
        Returns: Json
      }
      review_timesheet: {
        Args: { _approve: boolean; _note?: string; _timesheet_id: string }
        Returns: Json
      }
      revoke_client_consent: {
        Args: { _consent_id: string; _reason: string }
        Returns: undefined
      }
      revoke_entity_worker_invitation: {
        Args: { _invitation_id: string }
        Returns: undefined
      }
      revoke_user_role: {
        Args: {
          _reason?: string
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: Json
      }
      roc_version_for: {
        Args: { _house: string; _on: string }
        Returns: string
      }
      rollover_funding_period: { Args: { _period: string }; Returns: Json }
      run_retention_sweep: { Args: never; Returns: Json }
      run_rp_monthly_cycle: { Args: never; Returns: Json }
      run_timesheet_automation: { Args: never; Returns: Json }
      sah_carryover: {
        Args: {
          _client_id: string
          _from_quarter_start: string
          _to_quarter_start: string
        }
        Returns: Json
      }
      sah_price_cap: {
        Args: { _on_date?: string; _service_code: string; _tenant_id: string }
        Returns: number
      }
      sample_sc_recommendations_for_audit: {
        Args: {
          _baseline_pct?: number
          _period_end?: string
          _period_start?: string
        }
        Returns: Json
      }
      save_pm_intake_extraction: {
        Args: {
          _error?: string
          _extraction?: Json
          _intake_id: string
          _status: string
        }
        Returns: Json
      }
      scanner_is_working: {
        Args: { _bucket: string; _within?: string }
        Returns: boolean
      }
      seed_default_rates: { Args: { _tenant_id: string }; Returns: undefined }
      set_ai_connection: {
        Args: {
          _api_key?: string
          _endpoint_url?: string
          _model?: string
          _provider: string
        }
        Returns: Json
      }
      set_engagement_classification: {
        Args: {
          _care_plan_id: string
          _effective_from?: string
          _hcp_level?: number
          _management_type?: string
          _program: string
          _reason?: string
          _sah_classification?: number
          _status?: string
          _support_coordination_level?: number
        }
        Returns: string
      }
      set_firewall_mode: {
        Args: {
          _client_id: string
          _mode: Database["public"]["Enums"]["firewall_mode"]
        }
        Returns: undefined
      }
      set_my_worker_active: {
        Args: { _active: boolean; _ref_id: string; _worker_kind: string }
        Returns: undefined
      }
      set_participant_engagement: {
        Args: {
          _entity_id: string
          _participant_id: string
          _service_kind: string
        }
        Returns: string
      }
      set_provider_register_source: {
        Args: {
          _format?: string
          _is_active?: boolean
          _program: string
          _source_label: string
          _url: string
        }
        Returns: undefined
      }
      set_qualification_document_url: {
        Args: { _document_url: string; _qualification_id: string }
        Returns: undefined
      }
      set_tenant_plan: {
        Args: { _plan: string; _tenant_id: string }
        Returns: undefined
      }
      set_tenant_registration: {
        Args: {
          _program: string
          _registration_number?: string
          _status: string
          _tenant_id?: string
        }
        Returns: undefined
      }
      shift_span: {
        Args: { _end: string; _shift_date: string; _start: string }
        Returns: unknown
      }
      start_approval_workflow: {
        Args: {
          _amount?: number
          _entity_id: string
          _entity_type: string
          _subject?: string
        }
        Returns: string
      }
      statutory_claim_window_days: {
        Args: { _delivered: string }
        Returns: number
      }
      statutory_rollover_allowed: { Args: { _on?: string }; Returns: boolean }
      submit_timesheet: { Args: { _week_start: string }; Returns: Json }
      suggest_roster_fills: { Args: never; Returns: Json }
      svc_client_pii: {
        Args: { _client_id: string }
        Returns: {
          aged_care_number: string
          ndis_number: string
        }[]
      }
      svc_proda_claim_ndis: {
        Args: { _ids: string[] }
        Returns: {
          id: string
          ndis_number: string
        }[]
      }
      sweep_ops_exceptions: { Args: never; Returns: Json }
      sweep_overdue_shifts: { Args: never; Returns: Json }
      sweep_unscanned_uploads: { Args: { _limit?: number }; Returns: number }
      tenant_billable_seats: { Args: { _tenant_id: string }; Returns: number }
      tenant_can_claim_directly: {
        Args: { _program: string; _tenant_id: string }
        Returns: boolean
      }
      tenant_has_capability: {
        Args: { _capability: string; _tenant_id: string }
        Returns: boolean
      }
      tenant_jurisdiction: { Args: { _tenant: string }; Returns: string }
      tenant_trial_status: { Args: { _tenant_id: string }; Returns: Json }
      tenant_tz: { Args: { _tenant: string }; Returns: string }
      umbrella_fee_fraction: { Args: never; Returns: number }
      unattributed_upload_scans: {
        Args: never
        Returns: {
          bucket: string
          created_at: string
          path: string
          scan_status: string
        }[]
      }
      unverified_price_claims: {
        Args: { _tenant?: string }
        Returns: {
          id: string
          service_date: string
          support_item_number: string
          total: number
          unit_price: number
        }[]
      }
      update_my_entity_contact: {
        Args: {
          _contact_email?: string
          _entity_id: string
          _registered_address?: string
          _trading_name?: string
        }
        Returns: undefined
      }
      update_my_onboarding: {
        Args: { _entity_id: string; _fields: Json }
        Returns: undefined
      }
      upload_read_allowed: {
        Args: { _bucket: string; _created: string; _name: string }
        Returns: boolean
      }
      upload_scan_coverage: {
        Args: never
        Returns: {
          bucket: string
          infected: number
          is_public: boolean
          mode: string
          objects: number
          pending: number
          scanned: number
          unscanned: number
        }[]
      }
      upsert_client_allergy: {
        Args: {
          _allergen: string
          _client_id: string
          _notes?: string
          _reaction?: string
          _severity?: string
          _source?: string
          _source_document_id?: string
        }
        Returns: string
      }
      usign_get_decrypted_private_key: { Args: never; Returns: string }
      usign_set_signing_key: {
        Args: { _key_fingerprint: string; _pem: string; _public_key_jwk: Json }
        Returns: string
      }
      validate_agent_scope: {
        Args: { _action_type: string; _agent_id: string; _entity_type?: string }
        Returns: Json
      }
      validate_provider_registration: {
        Args: { _program: string; _tenant_id: string }
        Returns: string
      }
      validate_shift_completion: { Args: { _shift_id: string }; Returns: Json }
      verify_and_anchor_audit_chains: { Args: never; Returns: Json }
      verify_audit_chain: {
        Args: { _last_n?: number; _tenant: string }
        Returns: Json
      }
      verify_payroll_schads: {
        Args: { _run_id: string }
        Returns: {
          actual: number
          compliant: boolean
          employee_id: string
          employee_name: string
          expected: number
          is_subcontractor: boolean
          shortfall: number
        }[]
      }
      verify_tenant_registration: {
        Args: { _approve: boolean; _program: string; _tenant_id: string }
        Returns: undefined
      }
      worker_compliance_gap: {
        Args: { _employee: string; _on?: string }
        Returns: string
      }
      worker_mobile_clock_in: {
        Args: {
          _lat?: number
          _lng?: number
          _session_token: string
          _shift_id: string
        }
        Returns: string
      }
      worker_mobile_clock_out: {
        Args: {
          _lat?: number
          _lng?: number
          _notes?: string
          _session_token: string
          _shift_id: string
        }
        Returns: number
      }
      worker_mobile_complete_setup: {
        Args: { _device_info?: Json; _pin_hash: string; _token: string }
        Returns: {
          employee_id: string
          expires_at: string
          session_token: string
        }[]
      }
      worker_mobile_get_payslips: {
        Args: { _session_token: string }
        Returns: {
          deductions: number
          gross_salary: number
          id: string
          net_salary: number
          paid_at: string
          period_end: string
          period_start: string
          status: string
        }[]
      }
      worker_mobile_get_qualification_meta: {
        Args: { _qualification_id: string; _session_token: string }
        Returns: {
          document_url: string
          employee_id: string
          tenant_id: string
        }[]
      }
      worker_mobile_get_self: {
        Args: { _session_token: string }
        Returns: {
          email: string
          employee_id: string
          full_name: string
          job_position: string
        }[]
      }
      worker_mobile_get_today_shifts: {
        Args: { _session_token: string }
        Returns: {
          client_address: string
          client_id: string
          client_name: string
          end_time: string
          id: string
          notes: string
          shift_date: string
          start_time: string
          status: string
        }[]
      }
      worker_mobile_issue_session: {
        Args: { _device_info?: Json; _employee_id: string }
        Returns: {
          expires_at: string
          session_token: string
        }[]
      }
      worker_mobile_list_qualifications: {
        Args: { _session_token: string }
        Returns: {
          created_at: string
          days_until_expiry: number
          document_url: string
          expiry_date: string
          id: string
          is_expired: boolean
          issue_date: string
          issuing_state: string
          notes: string
          qualification_number: string
          qualification_type: Database["public"]["Enums"]["qualification_type_enum"]
        }[]
      }
      worker_mobile_lookup_by_email: {
        Args: { _email: string }
        Returns: {
          employee_id: string
        }[]
      }
      worker_mobile_set_qualification_document_url: {
        Args: {
          _document_url: string
          _qualification_id: string
          _session_token: string
        }
        Returns: undefined
      }
      worker_mobile_validate_invite: {
        Args: { _token: string }
        Returns: {
          email_sent_to: string
          employee_id: string
          employee_name: string
          expires_at: string
          invite_id: string
          tenant_id: string
        }[]
      }
      worker_mobile_validate_session: {
        Args: { _session_token: string }
        Returns: {
          employee_id: string
          session_id: string
          tenant_id: string
        }[]
      }
      worker_mobile_verify_pin: {
        Args: { _employee_id: string; _pin_hash: string }
        Returns: {
          locked_until: string
          ok: boolean
          reason: string
          remaining_attempts: number
        }[]
      }
      worker_roster_conflicts: {
        Args: {
          _date: string
          _employee_id: string
          _end?: string
          _start?: string
        }
        Returns: Json
      }
    }
    Enums: {
      agent_session_status: "active" | "paused" | "closed"
      app_role:
        | "platform_admin"
        | "company_admin"
        | "manager"
        | "employee"
        | "viewer"
        | "auditor"
        | "family"
        | "client"
        | "partner"
        | "provider"
      attachment_scan_status: "pending" | "clean" | "infected" | "error"
      deal_stage:
        | "new"
        | "qualified"
        | "proposal"
        | "negotiation"
        | "won"
        | "lost"
      expense_category:
        | "travel"
        | "meals"
        | "supplies"
        | "equipment"
        | "software"
        | "training"
        | "other"
        | "km_reimbursement"
        | "participant_activity"
        | "phone_data"
      expense_status: "draft" | "submitted" | "approved" | "rejected" | "posted"
      feedback_involvement:
        | "participant"
        | "family_or_carer"
        | "provider"
        | "worker"
        | "member_of_public"
        | "other"
      feedback_submission_type: "compliment" | "feedback" | "complaint"
      firewall_mode:
        | "standard"
        | "affiliation_opt_out"
        | "quarantined_coordination"
      form_type:
        | "enquiry"
        | "reimbursement"
        | "provider_invoice"
        | "provider_registration"
        | "feedback"
        | "privacy_complaint"
        | "incident"
        | "plan_review"
        | "whistleblower"
        | "participant_referral"
        | "ndis_intake"
        | "job_application"
      invoice_status:
        | "draft"
        | "sent"
        | "paid"
        | "overdue"
        | "cancelled"
        | "rejected"
        | "disputed"
        | "hold"
        | "approved"
      lead_status: "new" | "qualified" | "high_intent" | "converted"
      leave_status: "pending" | "approved" | "rejected"
      leave_type: "annual" | "sick" | "personal" | "unpaid" | "fdv"
      mo_status: "draft" | "confirmed" | "in_progress" | "done" | "cancelled"
      ndis_gst_treatment: "gst_free" | "taxable" | "out_of_scope"
      ndis_reportable_incident_category:
        | "death"
        | "serious_injury"
        | "abuse_or_neglect"
        | "unlawful_sexual_or_physical_contact"
        | "sexual_misconduct"
        | "unauthorised_restrictive_practice"
      ndis_support_category:
        | "core_daily_activities"
        | "core_consumables"
        | "core_social_community"
        | "core_transport"
        | "cb_support_coordination"
        | "cb_improved_daily_living"
        | "cb_improved_living_arrangements"
        | "cb_increased_social_community"
        | "cb_finding_keeping_job"
        | "cb_improved_relationships"
        | "cb_improved_health_wellbeing"
        | "cb_improved_learning"
        | "cb_improved_life_choices"
        | "capital_assistive_technology"
        | "capital_home_modifications"
        | "capital_sda"
      nominee_type:
        | "plan_nominee"
        | "correspondence_nominee"
        | "guardian"
        | "informal_support"
      onboarding_status:
        | "not_started"
        | "in_progress"
        | "submitted"
        | "approved"
        | "rejected"
      order_status: "draft" | "confirmed" | "shipped" | "invoiced" | "cancelled"
      partner_type: "customer" | "vendor" | "both"
      payment_method:
        | "bank_transfer"
        | "credit_card"
        | "cash"
        | "check"
        | "other"
      plan_management_type: "self_managed" | "plan_managed" | "ndia_managed"
      project_status:
        | "planning"
        | "active"
        | "on_hold"
        | "completed"
        | "cancelled"
      purchase_status:
        | "draft"
        | "sent"
        | "confirmed"
        | "received"
        | "billed"
        | "cancelled"
      qualification_type_enum:
        | "first_aid"
        | "cpr"
        | "police_check"
        | "manual_handling"
        | "ndis_worker_screening"
        | "mental_health_first_aid"
        | "wwcc_nsw"
        | "wwvp_act"
        | "blue_card_qld"
        | "wwcc_vic"
        | "wwcc_sa"
        | "wwcc_tas"
        | "wwcc_nt"
        | "wwcc_wa"
        | "mandatory_reporter"
        | "child_protection"
        | "anaphylaxis_management"
        | "asthma_first_aid"
        | "identifying_children_at_risk"
        | "ect_cert3"
        | "ect_diploma"
        | "ect_bachelor"
        | "aged_care_quality_standards"
        | "dementia_training"
        | "medication_management"
        | "palliative_care"
      risk_level: "low" | "medium" | "high" | "critical"
      stock_movement_type: "in" | "out" | "adjustment"
      subscription_plan:
        | "free"
        | "starter"
        | "professional"
        | "business"
        | "enterprise"
      task_priority: "low" | "medium" | "high" | "urgent"
      task_status: "todo" | "in_progress" | "review" | "done"
      ticket_priority: "low" | "medium" | "high" | "urgent"
      ticket_status: "new" | "in_progress" | "waiting" | "resolved" | "closed"
      workflow_action_type:
        | "send_notification"
        | "create_task"
        | "update_field"
        | "assign_user"
        | "send_email"
        | "call_webhook"
      workflow_trigger:
        | "deal_created"
        | "deal_stage_changed"
        | "invoice_created"
        | "invoice_overdue"
        | "task_completed"
        | "task_created"
        | "order_created"
        | "employee_added"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      agent_session_status: ["active", "paused", "closed"],
      app_role: [
        "platform_admin",
        "company_admin",
        "manager",
        "employee",
        "viewer",
        "auditor",
        "family",
        "client",
        "partner",
        "provider",
      ],
      attachment_scan_status: ["pending", "clean", "infected", "error"],
      deal_stage: [
        "new",
        "qualified",
        "proposal",
        "negotiation",
        "won",
        "lost",
      ],
      expense_category: [
        "travel",
        "meals",
        "supplies",
        "equipment",
        "software",
        "training",
        "other",
        "km_reimbursement",
        "participant_activity",
        "phone_data",
      ],
      expense_status: ["draft", "submitted", "approved", "rejected", "posted"],
      feedback_involvement: [
        "participant",
        "family_or_carer",
        "provider",
        "worker",
        "member_of_public",
        "other",
      ],
      feedback_submission_type: ["compliment", "feedback", "complaint"],
      firewall_mode: [
        "standard",
        "affiliation_opt_out",
        "quarantined_coordination",
      ],
      form_type: [
        "enquiry",
        "reimbursement",
        "provider_invoice",
        "provider_registration",
        "feedback",
        "privacy_complaint",
        "incident",
        "plan_review",
        "whistleblower",
        "participant_referral",
        "ndis_intake",
        "job_application",
      ],
      invoice_status: [
        "draft",
        "sent",
        "paid",
        "overdue",
        "cancelled",
        "rejected",
        "disputed",
        "hold",
        "approved",
      ],
      lead_status: ["new", "qualified", "high_intent", "converted"],
      leave_status: ["pending", "approved", "rejected"],
      leave_type: ["annual", "sick", "personal", "unpaid", "fdv"],
      mo_status: ["draft", "confirmed", "in_progress", "done", "cancelled"],
      ndis_gst_treatment: ["gst_free", "taxable", "out_of_scope"],
      ndis_reportable_incident_category: [
        "death",
        "serious_injury",
        "abuse_or_neglect",
        "unlawful_sexual_or_physical_contact",
        "sexual_misconduct",
        "unauthorised_restrictive_practice",
      ],
      ndis_support_category: [
        "core_daily_activities",
        "core_consumables",
        "core_social_community",
        "core_transport",
        "cb_support_coordination",
        "cb_improved_daily_living",
        "cb_improved_living_arrangements",
        "cb_increased_social_community",
        "cb_finding_keeping_job",
        "cb_improved_relationships",
        "cb_improved_health_wellbeing",
        "cb_improved_learning",
        "cb_improved_life_choices",
        "capital_assistive_technology",
        "capital_home_modifications",
        "capital_sda",
      ],
      nominee_type: [
        "plan_nominee",
        "correspondence_nominee",
        "guardian",
        "informal_support",
      ],
      onboarding_status: [
        "not_started",
        "in_progress",
        "submitted",
        "approved",
        "rejected",
      ],
      order_status: ["draft", "confirmed", "shipped", "invoiced", "cancelled"],
      partner_type: ["customer", "vendor", "both"],
      payment_method: [
        "bank_transfer",
        "credit_card",
        "cash",
        "check",
        "other",
      ],
      plan_management_type: ["self_managed", "plan_managed", "ndia_managed"],
      project_status: [
        "planning",
        "active",
        "on_hold",
        "completed",
        "cancelled",
      ],
      purchase_status: [
        "draft",
        "sent",
        "confirmed",
        "received",
        "billed",
        "cancelled",
      ],
      qualification_type_enum: [
        "first_aid",
        "cpr",
        "police_check",
        "manual_handling",
        "ndis_worker_screening",
        "mental_health_first_aid",
        "wwcc_nsw",
        "wwvp_act",
        "blue_card_qld",
        "wwcc_vic",
        "wwcc_sa",
        "wwcc_tas",
        "wwcc_nt",
        "wwcc_wa",
        "mandatory_reporter",
        "child_protection",
        "anaphylaxis_management",
        "asthma_first_aid",
        "identifying_children_at_risk",
        "ect_cert3",
        "ect_diploma",
        "ect_bachelor",
        "aged_care_quality_standards",
        "dementia_training",
        "medication_management",
        "palliative_care",
      ],
      risk_level: ["low", "medium", "high", "critical"],
      stock_movement_type: ["in", "out", "adjustment"],
      subscription_plan: [
        "free",
        "starter",
        "professional",
        "business",
        "enterprise",
      ],
      task_priority: ["low", "medium", "high", "urgent"],
      task_status: ["todo", "in_progress", "review", "done"],
      ticket_priority: ["low", "medium", "high", "urgent"],
      ticket_status: ["new", "in_progress", "waiting", "resolved", "closed"],
      workflow_action_type: [
        "send_notification",
        "create_task",
        "update_field",
        "assign_user",
        "send_email",
        "call_webhook",
      ],
      workflow_trigger: [
        "deal_created",
        "deal_stage_changed",
        "invoice_created",
        "invoice_overdue",
        "task_completed",
        "task_created",
        "order_created",
        "employee_added",
      ],
    },
  },
} as const
