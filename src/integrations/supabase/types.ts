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
    PostgrestVersion: "14.4"
  }
  public: {
    Tables: {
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
      api_keys: {
        Row: {
          created_at: string
          created_by: string | null
          expires_at: string | null
          id: string
          is_active: boolean
          key_hash: string
          key_prefix: string
          last_used_at: string | null
          name: string
          tenant_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          id?: string
          is_active?: boolean
          key_hash: string
          key_prefix: string
          last_used_at?: string | null
          name: string
          tenant_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          expires_at?: string | null
          id?: string
          is_active?: boolean
          key_hash?: string
          key_prefix?: string
          last_used_at?: string | null
          name?: string
          tenant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "api_keys_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
          },
        ]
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
      audit_logs: {
        Row: {
          action: string
          created_at: string
          entity_id: string | null
          entity_type: string
          id: string
          ip_address: string | null
          new_data: Json | null
          old_data: Json | null
          tenant_id: string
          user_id: string | null
        }
        Insert: {
          action: string
          created_at?: string
          entity_id?: string | null
          entity_type: string
          id?: string
          ip_address?: string | null
          new_data?: Json | null
          old_data?: Json | null
          tenant_id: string
          user_id?: string | null
        }
        Update: {
          action?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string
          id?: string
          ip_address?: string | null
          new_data?: Json | null
          old_data?: Json | null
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
      audit_results: {
        Row: {
          auditor_user_id: string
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
          auditor_user_id: string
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
          auditor_user_id?: string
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
          assigned_at: string
          assigned_by: string
          auditor_user_id: string
          created_at: string
          expires_at: string | null
          id: string
          status: string
          tenant_id: string
        }
        Insert: {
          assigned_at?: string
          assigned_by: string
          auditor_user_id: string
          created_at?: string
          expires_at?: string | null
          id?: string
          status?: string
          tenant_id: string
        }
        Update: {
          assigned_at?: string
          assigned_by?: string
          auditor_user_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          status?: string
          tenant_id?: string
        }
        Relationships: [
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
      care_plan_goals: {
        Row: {
          care_plan_id: string
          category: string
          created_at: string
          goal_text: string
          id: string
          is_demo_data: boolean
          progress_notes: string | null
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
          support_category?: string
          tenant_id?: string
          unit_price?: number | null
          updated_at?: string
        }
        Relationships: [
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
          ndis_number: string | null
          notes: string | null
          plan_end_date: string
          plan_manager: string | null
          plan_start_date: string
          plan_type: string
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
          ndis_number?: string | null
          notes?: string | null
          plan_end_date: string
          plan_manager?: string | null
          plan_start_date: string
          plan_type?: string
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
          ndis_number?: string | null
          notes?: string | null
          plan_end_date?: string
          plan_manager?: string | null
          plan_start_date?: string
          plan_type?: string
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
          hours_lower: number
          hours_upper?: number | null
          id?: string
          subsidised_hours_per_fortnight: number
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
          ccs_percent: number
          ccs_response?: Json | null
          ccs_subsidy_cents: number
          centre_id: string
          created_at?: string
          enrolment_id: string
          hourly_fee_cents: number
          hours_attended: number
          id?: string
          parent_gap_cents: number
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
            foreignKeyName: "childcare_ccs_claim_queue_attendance_id_fkey"
            columns: ["attendance_id"]
            isOneToOne: false
            referencedRelation: "childcare_attendance"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_ccs_claim_queue_booking_id_fkey"
            columns: ["booking_id"]
            isOneToOne: true
            referencedRelation: "childcare_bookings"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_ccs_claim_queue_centre_id_fkey"
            columns: ["centre_id"]
            isOneToOne: false
            referencedRelation: "childcare_centres"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_ccs_claim_queue_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: false
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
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
          ccs_percent: number
          effective_from: string
          hourly_cap_cents: number
          id?: string
          income_lower_cents: number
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
          photo_urls: string[]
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
          photo_urls?: string[]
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
          photo_urls?: string[]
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
            foreignKeyName: "childcare_daily_reports_attendance_id_fkey"
            columns: ["attendance_id"]
            isOneToOne: false
            referencedRelation: "childcare_attendance"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_daily_reports_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: false
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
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
          activity_hours_per_fortnight: number
          activity_test_band: string
          created_at?: string
          cwa_reference?: string | null
          cwa_signed_at?: string | null
          deleted_at?: string | null
          enrolment_id: string
          family_income_cents: number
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
            foreignKeyName: "childcare_family_ccs_profiles_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: true
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_family_ccs_profiles_guardian_id_fkey"
            columns: ["guardian_id"]
            isOneToOne: false
            referencedRelation: "childcare_guardians"
            referencedColumns: ["id"]
          },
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
          authorised_ip: unknown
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
          authorised_ip?: unknown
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
          authorised_ip?: unknown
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
            foreignKeyName: "childcare_parent_dd_authorisations_enrolment_id_fkey"
            columns: ["enrolment_id"]
            isOneToOne: false
            referencedRelation: "childcare_enrolments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "childcare_parent_dd_authorisations_guardian_id_fkey"
            columns: ["guardian_id"]
            isOneToOne: false
            referencedRelation: "childcare_guardians"
            referencedColumns: ["id"]
          },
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
          is_within_geofence: boolean | null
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
          is_within_geofence?: boolean | null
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
          is_within_geofence?: boolean | null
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
      client_consents: {
        Row: {
          client_id: string
          consent_type: string
          created_at: string
          expires_at: string | null
          granted_at: string
          granted_by: string
          id: string
          is_demo_data: boolean
          notes: string | null
          revoked_at: string | null
          tenant_id: string
        }
        Insert: {
          client_id: string
          consent_type: string
          created_at?: string
          expires_at?: string | null
          granted_at?: string
          granted_by: string
          id?: string
          is_demo_data?: boolean
          notes?: string | null
          revoked_at?: string | null
          tenant_id: string
        }
        Update: {
          client_id?: string
          consent_type?: string
          created_at?: string
          expires_at?: string | null
          granted_at?: string
          granted_by?: string
          id?: string
          is_demo_data?: boolean
          notes?: string | null
          revoked_at?: string | null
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
          client_id: string
          created_at: string
          email: string | null
          id: string
          is_demo_data: boolean
          is_emergency: boolean
          is_primary: boolean
          name: string
          notes: string | null
          phone: string | null
          relationship: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id: string
          created_at?: string
          email?: string | null
          id?: string
          is_demo_data?: boolean
          is_emergency?: boolean
          is_primary?: boolean
          name: string
          notes?: string | null
          phone?: string | null
          relationship?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string
          created_at?: string
          email?: string | null
          id?: string
          is_demo_data?: boolean
          is_emergency?: boolean
          is_primary?: boolean
          name?: string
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
          author_id: string | null
          client_id: string
          content: string
          created_at: string
          id: string
          is_demo_data: boolean
          is_task: boolean
          note_type: string
          related_goal_id: string | null
          shift_id: string | null
          task_completed: boolean
          task_completed_at: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          author_id?: string | null
          client_id: string
          content: string
          created_at?: string
          id?: string
          is_demo_data?: boolean
          is_task?: boolean
          note_type?: string
          related_goal_id?: string | null
          shift_id?: string | null
          task_completed?: boolean
          task_completed_at?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          author_id?: string | null
          client_id?: string
          content?: string
          created_at?: string
          id?: string
          is_demo_data?: boolean
          is_task?: boolean
          note_type?: string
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
          block_reason: string | null
          care_plan_id: string | null
          checklist_id: string | null
          client_id: string
          completed_at: string | null
          completion_blocked: boolean | null
          compliance_status: string
          created_at: string
          created_by: string | null
          day_type: string | null
          employee_id: string | null
          end_time: string
          id: string
          is_demo_data: boolean
          is_locked: boolean | null
          is_recurring: boolean | null
          locked_at: string | null
          mileage_km: number | null
          mileage_verified: boolean | null
          ndis_support_item_number: string | null
          notes: string | null
          pre_shift_completed_at: string | null
          recurrence_pattern: string | null
          regulatory_override: boolean
          schads_level: number | null
          segment: string
          shift_date: string
          shift_pay_locked: boolean
          shift_pay_locked_at: string | null
          sla_breach: boolean | null
          sla_notes_submitted_at: string | null
          start_time: string
          status: string
          sync_status: string | null
          tenant_id: string
          title: string | null
          unit_price: number | null
          updated_at: string
        }
        Insert: {
          allowances_json?: Json | null
          approved_by?: string | null
          block_reason?: string | null
          care_plan_id?: string | null
          checklist_id?: string | null
          client_id: string
          completed_at?: string | null
          completion_blocked?: boolean | null
          compliance_status?: string
          created_at?: string
          created_by?: string | null
          day_type?: string | null
          employee_id?: string | null
          end_time: string
          id?: string
          is_demo_data?: boolean
          is_locked?: boolean | null
          is_recurring?: boolean | null
          locked_at?: string | null
          mileage_km?: number | null
          mileage_verified?: boolean | null
          ndis_support_item_number?: string | null
          notes?: string | null
          pre_shift_completed_at?: string | null
          recurrence_pattern?: string | null
          regulatory_override?: boolean
          schads_level?: number | null
          segment?: string
          shift_date: string
          shift_pay_locked?: boolean
          shift_pay_locked_at?: string | null
          sla_breach?: boolean | null
          sla_notes_submitted_at?: string | null
          start_time: string
          status?: string
          sync_status?: string | null
          tenant_id: string
          title?: string | null
          unit_price?: number | null
          updated_at?: string
        }
        Update: {
          allowances_json?: Json | null
          approved_by?: string | null
          block_reason?: string | null
          care_plan_id?: string | null
          checklist_id?: string | null
          client_id?: string
          completed_at?: string | null
          completion_blocked?: boolean | null
          compliance_status?: string
          created_at?: string
          created_by?: string | null
          day_type?: string | null
          employee_id?: string | null
          end_time?: string
          id?: string
          is_demo_data?: boolean
          is_locked?: boolean | null
          is_recurring?: boolean | null
          locked_at?: string | null
          mileage_km?: number | null
          mileage_verified?: boolean | null
          ndis_support_item_number?: string | null
          notes?: string | null
          pre_shift_completed_at?: string | null
          recurrence_pattern?: string | null
          regulatory_override?: boolean
          schads_level?: number | null
          segment?: string
          shift_date?: string
          shift_pay_locked?: boolean
          shift_pay_locked_at?: string | null
          sla_breach?: boolean | null
          sla_notes_submitted_at?: string | null
          start_time?: string
          status?: string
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
          city: string | null
          company: string | null
          country: string | null
          created_at: string
          created_by: string | null
          date_of_birth: string | null
          deleted_at: string | null
          email: string | null
          external_id: string | null
          geofence_radius_meters: number | null
          id: string
          is_demo_data: boolean
          latitude: number | null
          longitude: number | null
          metadata: Json | null
          name: string
          ndis_number: string | null
          notes: string | null
          phone: string | null
          plan_manager_email: string | null
          plan_manager_name: string | null
          plan_manager_phone: string | null
          primary_disability: string | null
          segment: string
          state: string | null
          status: string
          support_coordinator_email: string | null
          support_coordinator_name: string | null
          support_coordinator_phone: string | null
          support_level: string | null
          tenant_id: string
          updated_at: string
          zip_code: string | null
        }
        Insert: {
          address?: string | null
          aged_care_number?: string | null
          city?: string | null
          company?: string | null
          country?: string | null
          created_at?: string
          created_by?: string | null
          date_of_birth?: string | null
          deleted_at?: string | null
          email?: string | null
          external_id?: string | null
          geofence_radius_meters?: number | null
          id?: string
          is_demo_data?: boolean
          latitude?: number | null
          longitude?: number | null
          metadata?: Json | null
          name: string
          ndis_number?: string | null
          notes?: string | null
          phone?: string | null
          plan_manager_email?: string | null
          plan_manager_name?: string | null
          plan_manager_phone?: string | null
          primary_disability?: string | null
          segment?: string
          state?: string | null
          status?: string
          support_coordinator_email?: string | null
          support_coordinator_name?: string | null
          support_coordinator_phone?: string | null
          support_level?: string | null
          tenant_id: string
          updated_at?: string
          zip_code?: string | null
        }
        Update: {
          address?: string | null
          aged_care_number?: string | null
          city?: string | null
          company?: string | null
          country?: string | null
          created_at?: string
          created_by?: string | null
          date_of_birth?: string | null
          deleted_at?: string | null
          email?: string | null
          external_id?: string | null
          geofence_radius_meters?: number | null
          id?: string
          is_demo_data?: boolean
          latitude?: number | null
          longitude?: number | null
          metadata?: Json | null
          name?: string
          ndis_number?: string | null
          notes?: string | null
          phone?: string | null
          plan_manager_email?: string | null
          plan_manager_name?: string | null
          plan_manager_phone?: string | null
          primary_disability?: string | null
          segment?: string
          state?: string | null
          status?: string
          support_coordinator_email?: string | null
          support_coordinator_name?: string | null
          support_coordinator_phone?: string | null
          support_level?: string | null
          tenant_id?: string
          updated_at?: string
          zip_code?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "clients_tenant_id_fkey"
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
          is_published: boolean
          price: number | null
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
          is_published?: boolean
          price?: number | null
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
          is_published?: boolean
          price?: number | null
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
          onboarding_approved_at: string | null
          onboarding_approved_by: string | null
          onboarding_rejection_reason: string | null
          onboarding_status: Database["public"]["Enums"]["onboarding_status"]
          onboarding_submitted_at: string | null
          phone: string | null
          position: string | null
          salary: number | null
          schads_employment_type: string | null
          schads_level: number | null
          schads_pay_point: number | null
          super_fund_name: string | null
          super_member_number: string | null
          super_usi: string | null
          tenant_id: string
          updated_at: string
          user_id: string | null
        }
        Insert: {
          address?: string | null
          bank_account_name?: string | null
          bank_account_number?: string | null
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
          onboarding_approved_at?: string | null
          onboarding_approved_by?: string | null
          onboarding_rejection_reason?: string | null
          onboarding_status?: Database["public"]["Enums"]["onboarding_status"]
          onboarding_submitted_at?: string | null
          phone?: string | null
          position?: string | null
          salary?: number | null
          schads_employment_type?: string | null
          schads_level?: number | null
          schads_pay_point?: number | null
          super_fund_name?: string | null
          super_member_number?: string | null
          super_usi?: string | null
          tenant_id: string
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          address?: string | null
          bank_account_name?: string | null
          bank_account_number?: string | null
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
          onboarding_approved_at?: string | null
          onboarding_approved_by?: string | null
          onboarding_rejection_reason?: string | null
          onboarding_status?: Database["public"]["Enums"]["onboarding_status"]
          onboarding_submitted_at?: string | null
          phone?: string | null
          position?: string | null
          salary?: number | null
          schads_employment_type?: string | null
          schads_level?: number | null
          schads_pay_point?: number | null
          super_fund_name?: string | null
          super_member_number?: string | null
          super_usi?: string | null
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
            foreignKeyName: "employees_tenant_id_fkey"
            columns: ["tenant_id"]
            isOneToOne: false
            referencedRelation: "tenants"
            referencedColumns: ["id"]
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
      family_portal_feedback: {
        Row: {
          client_id: string
          comments: string | null
          created_at: string
          id: string
          portal_user_id: string | null
          rating: string
          shift_id: string
          tenant_id: string
        }
        Insert: {
          client_id: string
          comments?: string | null
          created_at?: string
          id?: string
          portal_user_id?: string | null
          rating?: string
          shift_id: string
          tenant_id: string
        }
        Update: {
          client_id?: string
          comments?: string | null
          created_at?: string
          id?: string
          portal_user_id?: string | null
          rating?: string
          shift_id?: string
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
          client_id: string | null
          created_at: string | null
          email: string
          guardian_id: string | null
          id: string
          is_active: boolean | null
          last_login: string | null
          name: string
          relationship: string | null
          tenant_id: string
          updated_at: string | null
          verification_method: string | null
          verified_at: string | null
        }
        Insert: {
          access_token?: string | null
          client_id?: string | null
          created_at?: string | null
          email: string
          guardian_id?: string | null
          id?: string
          is_active?: boolean | null
          last_login?: string | null
          name: string
          relationship?: string | null
          tenant_id: string
          updated_at?: string | null
          verification_method?: string | null
          verified_at?: string | null
        }
        Update: {
          access_token?: string | null
          client_id?: string | null
          created_at?: string | null
          email?: string
          guardian_id?: string | null
          id?: string
          is_active?: boolean | null
          last_login?: string | null
          name?: string
          relationship?: string | null
          tenant_id?: string
          updated_at?: string | null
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
          segment: string
          spent_amount: number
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
          segment?: string
          spent_amount?: number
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
          segment?: string
          spent_amount?: number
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
          government_subsidy_rate: number
          hcp_level: number
          id: string
          is_active: boolean
          price_per_unit: number
          service_category: string
          service_code: string
          service_name: string
          tenant_id: string
          unit: string
          updated_at: string
        }
        Insert: {
          client_contribution?: number
          created_at?: string
          effective_from?: string | null
          effective_to?: string | null
          government_subsidy_rate?: number
          hcp_level?: number
          id?: string
          is_active?: boolean
          price_per_unit?: number
          service_category?: string
          service_code: string
          service_name: string
          tenant_id: string
          unit?: string
          updated_at?: string
        }
        Update: {
          client_contribution?: number
          created_at?: string
          effective_from?: string | null
          effective_to?: string | null
          government_subsidy_rate?: number
          hcp_level?: number
          id?: string
          is_active?: boolean
          price_per_unit?: number
          service_category?: string
          service_code?: string
          service_name?: string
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
      incidents: {
        Row: {
          assigned_to: string | null
          client_id: string
          created_at: string | null
          description: string
          employee_id: string | null
          follow_up_notes: string | null
          follow_up_required: boolean | null
          id: string
          immediate_action_taken: string | null
          incident_type: string
          investigation_notes: string | null
          is_demo_data: boolean
          program: string | null
          reported_at: string | null
          reported_to: string | null
          requires_review: boolean
          resolution_date: string | null
          resolution_notes: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          severity: string
          shift_id: string | null
          status: string
          tenant_id: string
          updated_at: string | null
        }
        Insert: {
          assigned_to?: string | null
          client_id: string
          created_at?: string | null
          description: string
          employee_id?: string | null
          follow_up_notes?: string | null
          follow_up_required?: boolean | null
          id?: string
          immediate_action_taken?: string | null
          incident_type?: string
          investigation_notes?: string | null
          is_demo_data?: boolean
          program?: string | null
          reported_at?: string | null
          reported_to?: string | null
          requires_review?: boolean
          resolution_date?: string | null
          resolution_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          severity?: string
          shift_id?: string | null
          status?: string
          tenant_id: string
          updated_at?: string | null
        }
        Update: {
          assigned_to?: string | null
          client_id?: string
          created_at?: string | null
          description?: string
          employee_id?: string | null
          follow_up_notes?: string | null
          follow_up_required?: boolean | null
          id?: string
          immediate_action_taken?: string | null
          incident_type?: string
          investigation_notes?: string | null
          is_demo_data?: boolean
          program?: string | null
          reported_at?: string | null
          reported_to?: string | null
          requires_review?: boolean
          resolution_date?: string | null
          resolution_notes?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          severity?: string
          shift_id?: string | null
          status?: string
          tenant_id?: string
          updated_at?: string | null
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
            foreignKeyName: "incidents_shift_id_fkey"
            columns: ["shift_id"]
            isOneToOne: false
            referencedRelation: "client_shifts"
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
          id: string
          invoice_id: string
          is_demo_data: boolean
          quantity: number
          service_date: string | null
          sort_order: number | null
          subtotal: number | null
          tax_rate: number
          tenant_id: string
          unit_price: number
        }
        Insert: {
          created_at?: string
          description: string
          id?: string
          invoice_id: string
          is_demo_data?: boolean
          quantity?: number
          service_date?: string | null
          sort_order?: number | null
          subtotal?: number | null
          tax_rate?: number
          tenant_id: string
          unit_price?: number
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          invoice_id?: string
          is_demo_data?: boolean
          quantity?: number
          service_date?: string | null
          sort_order?: number | null
          subtotal?: number | null
          tax_rate?: number
          tenant_id?: string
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
          external_id: string | null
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
          external_id?: string | null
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
          external_id?: string | null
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
          created_by: string | null
          department: string | null
          description: string | null
          employment_type: string
          id: string
          is_published: boolean
          requirements: string | null
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          department?: string | null
          description?: string | null
          employment_type?: string
          id?: string
          is_published?: boolean
          requirements?: string | null
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          department?: string | null
          description?: string | null
          employment_type?: string
          id?: string
          is_published?: boolean
          requirements?: string | null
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
          body: string | null
          category: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          is_demo_data: boolean
          is_published: boolean
          tenant_id: string
          title: string
          updated_at: string
          views: number | null
        }
        Insert: {
          body?: string | null
          category?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          is_demo_data?: boolean
          is_published?: boolean
          tenant_id: string
          title: string
          updated_at?: string
          views?: number | null
        }
        Update: {
          body?: string | null
          category?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          is_demo_data?: boolean
          is_published?: boolean
          tenant_id?: string
          title?: string
          updated_at?: string
          views?: number | null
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
      ndis_claims: {
        Row: {
          claim_date: string | null
          claim_reference: string | null
          client_id: string
          created_at: string | null
          id: string
          invoice_id: string | null
          notes: string | null
          proda_response: Json | null
          quantity: number | null
          service_booking_id: string | null
          shift_id: string | null
          status: string | null
          submitted_at: string | null
          support_item_number: string
          tenant_id: string
          total: number | null
          unit_price: number | null
          updated_at: string | null
        }
        Insert: {
          claim_date?: string | null
          claim_reference?: string | null
          client_id: string
          created_at?: string | null
          id?: string
          invoice_id?: string | null
          notes?: string | null
          proda_response?: Json | null
          quantity?: number | null
          service_booking_id?: string | null
          shift_id?: string | null
          status?: string | null
          submitted_at?: string | null
          support_item_number: string
          tenant_id: string
          total?: number | null
          unit_price?: number | null
          updated_at?: string | null
        }
        Update: {
          claim_date?: string | null
          claim_reference?: string | null
          client_id?: string
          created_at?: string | null
          id?: string
          invoice_id?: string | null
          notes?: string | null
          proda_response?: Json | null
          quantity?: number | null
          service_booking_id?: string | null
          shift_id?: string | null
          status?: string | null
          submitted_at?: string | null
          support_item_number?: string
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
          id: string
          price_national: number | null
          price_remote: number | null
          price_very_remote: number | null
          registration_group: string | null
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
          id?: string
          price_national?: number | null
          price_remote?: number | null
          price_very_remote?: number | null
          registration_group?: string | null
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
          id?: string
          price_national?: number | null
          price_remote?: number | null
          price_very_remote?: number | null
          registration_group?: string | null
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
          id: string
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
          id?: string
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
          id?: string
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
          created_at: string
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
          created_at?: string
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
          created_at?: string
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
      regulatory_notifications: {
        Row: {
          client_id: string | null
          created_at: string
          due_at: string
          id: string
          incident_id: string
          notes: string | null
          payload: Json
          priority: number
          program: string
          reference_number: string | null
          regulator: string
          status: string
          submitted_at: string | null
          submitted_by: string | null
          tenant_id: string
          updated_at: string
        }
        Insert: {
          client_id?: string | null
          created_at?: string
          due_at: string
          id?: string
          incident_id: string
          notes?: string | null
          payload?: Json
          priority: number
          program: string
          reference_number?: string | null
          regulator: string
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          tenant_id: string
          updated_at?: string
        }
        Update: {
          client_id?: string | null
          created_at?: string
          due_at?: string
          id?: string
          incident_id?: string
          notes?: string | null
          payload?: Json
          priority?: number
          program?: string
          reference_number?: string | null
          regulator?: string
          status?: string
          submitted_at?: string | null
          submitted_by?: string | null
          tenant_id?: string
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
      schads_pay_rates: {
        Row: {
          base_hourly_rate: number
          broken_shift_allowance: number
          classification_level: number
          created_at: string
          description: string
          effective_from: string
          effective_to: string | null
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
          sunday_multiplier: number
          tenant_id: string
          updated_at: string
        }
        Insert: {
          base_hourly_rate: number
          broken_shift_allowance?: number
          classification_level: number
          created_at?: string
          description: string
          effective_from?: string
          effective_to?: string | null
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
          sunday_multiplier?: number
          tenant_id: string
          updated_at?: string
        }
        Update: {
          base_hourly_rate?: number
          broken_shift_allowance?: number
          classification_level?: number
          created_at?: string
          description?: string
          effective_from?: string
          effective_to?: string | null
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
          sunday_multiplier?: number
          tenant_id?: string
          updated_at?: string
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
          id: string
          offered_at: string | null
          offered_to_employee_id: string
          responded_at: string | null
          shift_id: string
          status: string
          tenant_id: string
        }
        Insert: {
          id?: string
          offered_at?: string | null
          offered_to_employee_id: string
          responded_at?: string | null
          shift_id: string
          status?: string
          tenant_id: string
        }
        Update: {
          id?: string
          offered_at?: string | null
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
      sms_logs: {
        Row: {
          created_at: string
          created_by: string | null
          direction: string
          error_message: string | null
          id: string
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
      subscription_plans: {
        Row: {
          annual_price_cents: number | null
          code: string
          created_at: string
          display_name: string
          display_order: number
          features: Json
          id: string
          is_public: boolean
          max_active_clients_per_capability: number | null
          max_capabilities: number | null
          monthly_price_cents: number | null
          updated_at: string
        }
        Insert: {
          annual_price_cents?: number | null
          code: string
          created_at?: string
          display_name: string
          display_order: number
          features?: Json
          id?: string
          is_public?: boolean
          max_active_clients_per_capability?: number | null
          max_capabilities?: number | null
          monthly_price_cents?: number | null
          updated_at?: string
        }
        Update: {
          annual_price_cents?: number | null
          code?: string
          created_at?: string
          display_name?: string
          display_order?: number
          features?: Json
          id?: string
          is_public?: boolean
          max_active_clients_per_capability?: number | null
          max_capabilities?: number | null
          monthly_price_cents?: number | null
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
          start_date: string
          status: string
          tenant_id: string
          trial_ends_at: string | null
          updated_at: string
        }
        Insert: {
          billing_cycle?: string | null
          billing_cycle_start?: string
          created_at?: string
          created_by?: string | null
          current_usage?: number
          deleted_at?: string | null
          end_date?: string | null
          id?: string
          monthly_limit?: number
          name: string
          next_invoice_date?: string | null
          partner_id?: string | null
          plan_code?: string | null
          recurring_amount?: number | null
          recurring_interval?: string
          start_date?: string
          status?: string
          tenant_id: string
          trial_ends_at?: string | null
          updated_at?: string
        }
        Update: {
          billing_cycle?: string | null
          billing_cycle_start?: string
          created_at?: string
          created_by?: string | null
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
          start_date?: string
          status?: string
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
          created_at: string
          created_by: string | null
          deleted_at: string | null
          description: string | null
          id: string
          is_published: boolean
          questions: Json
          response_count: number | null
          status: string
          tenant_id: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_published?: boolean
          questions?: Json
          response_count?: number | null
          status?: string
          tenant_id: string
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          description?: string | null
          id?: string
          is_published?: boolean
          questions?: Json
          response_count?: number | null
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
          environment: string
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
          locale: string | null
          max_modules: number
          name: string
          org_status: string
          plan: Database["public"]["Enums"]["subscription_plan"]
          retention_expires_at: string | null
          slug: string
          timezone: string | null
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
          locale?: string | null
          max_modules?: number
          name: string
          org_status?: string
          plan?: Database["public"]["Enums"]["subscription_plan"]
          retention_expires_at?: string | null
          slug: string
          timezone?: string | null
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
          locale?: string | null
          max_modules?: number
          name?: string
          org_status?: string
          plan?: Database["public"]["Enums"]["subscription_plan"]
          retention_expires_at?: string | null
          slug?: string
          timezone?: string | null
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
      webhook_endpoints: {
        Row: {
          created_at: string
          created_by: string | null
          events: string[]
          id: string
          is_active: boolean
          secret: string | null
          tenant_id: string
          updated_at: string
          url: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          events?: string[]
          id?: string
          is_active?: boolean
          secret?: string | null
          tenant_id: string
          updated_at?: string
          url: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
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
          employee_id: string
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
          employee_id: string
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
          employee_id?: string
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
      agent_record_error: { Args: { _agent_id: string }; Returns: Json }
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
      calculate_tenant_billing: { Args: { _tenant_id: string }; Returns: Json }
      can_roster_educator: {
        Args: { _employee_id: string; _shift_start: string }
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
      cleanup_agent_memory: { Args: never; Returns: Json }
      complete_manufacturing_order: {
        Args: { _order_id: string; _user_id: string }
        Returns: Json
      }
      compute_ccs_activity_band: { Args: { _hours: number }; Returns: string }
      compute_intake_completeness: {
        Args: { _client_id: string }
        Returns: Json
      }
      confirm_sales_order: {
        Args: { _order_id: string; _user_id: string }
        Returns: Json
      }
      create_shift_with_override: {
        Args: { _blocked_reasons: Json; _justification: string; _shift: Json }
        Returns: string
      }
      dashboard_stats: { Args: { _tenant_id: string }; Returns: Json }
      delete_email: {
        Args: { message_id: number; queue_name: string }
        Returns: boolean
      }
      delete_employee_qualification: {
        Args: { _qualification_id: string }
        Returns: undefined
      }
      enqueue_email: {
        Args: { payload: Json; queue_name: string }
        Returns: number
      }
      evaluate_system_health: { Args: { _tenant_id: string }; Returns: Json }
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
      generate_billing_snapshot: {
        Args: { _period_end: string; _period_start: string; _tenant_id: string }
        Returns: Json
      }
      get_qualification_document_path: {
        Args: { _qualification_id: string }
        Returns: {
          document_url: string
          expires_at: string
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
        Args: { _limit?: number; _query: string; _tenant_id: string }
        Returns: {
          entity_id: string
          entity_type: string
          route: string
          subtitle: string
          title: string
        }[]
      }
      has_compliance_doc_access: {
        Args: { _doc_id: string; _email: string }
        Returns: boolean
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      increment_usage: {
        Args: { _cost: number; _tenant_id: string }
        Returns: Json
      }
      is_childcare_manager: { Args: { _user_id: string }; Returns: boolean }
      is_reportable_incident: {
        Args: { _severity: string; _type: string }
        Returns: boolean
      }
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
      mark_overdue_regulatory_notifications: { Args: never; Returns: number }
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
      move_to_dlq: {
        Args: {
          dlq_name: string
          message_id: number
          payload: Json
          source_queue: string
        }
        Returns: number
      }
      process_pending_events: { Args: never; Returns: Json }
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
      set_qualification_document_url: {
        Args: { _document_url: string; _qualification_id: string }
        Returns: undefined
      }
      tenant_has_capability: {
        Args: { _capability: string; _tenant_id: string }
        Returns: boolean
      }
      validate_agent_scope: {
        Args: { _action_type: string; _agent_id: string; _entity_type?: string }
        Returns: Json
      }
      validate_shift_completion: { Args: { _shift_id: string }; Returns: Json }
      worker_mobile_complete_setup: {
        Args: { _device_info?: Json; _pin_hash: string; _token: string }
        Returns: {
          employee_id: string
          expires_at: string
          session_token: string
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
      expense_status: "draft" | "submitted" | "approved" | "rejected" | "posted"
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
      leave_type: "annual" | "sick" | "personal" | "unpaid"
      mo_status: "draft" | "confirmed" | "in_progress" | "done" | "cancelled"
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
      subscription_plan: "free" | "professional" | "enterprise"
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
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
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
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
      ],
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
      ],
      expense_status: ["draft", "submitted", "approved", "rejected", "posted"],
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
      leave_type: ["annual", "sick", "personal", "unpaid"],
      mo_status: ["draft", "confirmed", "in_progress", "done", "cancelled"],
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
      subscription_plan: ["free", "professional", "enterprise"],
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
