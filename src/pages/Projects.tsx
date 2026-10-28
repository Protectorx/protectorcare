import { useState } from "react";
import { Plus, Loader2, FolderKanban } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, DragEndEvent, useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { logAuditAction } from "@/lib/audit-log";
import { onProjectCompleted } from "@/lib/automations/projects-finance";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { reportSaveError, reportSaveSuccess, fieldA11y, errorId } from "@/lib/form-feedback";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { ModuleHeader } from "@/components/ModuleHeader";

const projectSchema = z.object({
  name: z.string().trim().min(2, "Project name is required"),
  description: z.string().optional(),
  startDate: z.string().optional(),
  deadline: z.string().optional(),
  budget: z.coerce.number().min(0, "Budget cannot be negative").optional(),
}).refine((d) => !d.startDate || !d.deadline || d.deadline >= d.startDate, { path: ["deadline"], message: "Deadline must be on or after the start date" });
const taskSchema = z.object({
  title: z.string().trim().min(2, "Task title is required"),
  description: z.string().optional(),
  projectId: z.string().min(1, "Select a project"),
  priority: z.enum(["low", "medium", "high", "urgent"]),
  dueDate: z.string().optional(),
});
type ProjectFormData = z.infer<typeof projectSchema>;
type TaskFormData = z.infer<typeof taskSchema>;

const taskStages = [
  { name: "To Do", value: "todo", color: "bg-muted border-border" },
  { name: "In Progress", value: "in_progress", color: "bg-info/10 border-info/30" },
  { name: "Review", value: "review", color: "bg-warning/10 border-warning/30" },
  { name: "Done", value: "done", color: "bg-success/10 border-success/30" },
];
const priorityColors: Record<string, string> = { low: "bg-muted text-muted-foreground", medium: "bg-info/10 text-info", high: "bg-warning/10 text-warning-emphasis", urgent: "bg-destructive/10 text-destructive" };
const projectStatusColors: Record<string, string> = { planning: "bg-muted text-muted-foreground", active: "bg-success/10 text-success", on_hold: "bg-warning/10 text-warning-emphasis", completed: "bg-primary/10 text-primary", cancelled: "bg-destructive/10 text-destructive" };

interface Task { id: string; title: string; status: string; priority: string; projects: { name: string } | null; }

function DroppableColumn({ stageValue, children }: { stageValue: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: stageValue });
  return (
    <div ref={setNodeRef} className={`space-y-2 min-h-[200px] p-2 rounded-lg border-2 border-dashed transition-colors ${isOver ? "border-primary/50 bg-primary/5" : "border-transparent hover:border-muted"}`}>
      {children}
    </div>
  );
}

function DraggableTaskCard({ task, stageColor }: { task: Task; stageColor: string }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, data: { stage: task.status } });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  return (
    <Card ref={setNodeRef} style={style} {...attributes} {...listeners} className={`${stageColor} border cursor-grab active:cursor-grabbing`}>
      <CardContent className="p-3">
        <p className="text-sm font-semibold mb-1 line-clamp-2">{task.title}</p>
        <div className="flex items-center justify-between">
          <Badge className={`text-[10px] ${priorityColors[task.priority]}`}>{task.priority}</Badge>
          <span className="text-[10px] text-muted-foreground">{task.projects?.name}</span>
        </div>
      </CardContent>
    </Card>
  );
}

export default function Projects() {
  const [isProjectOpen, setIsProjectOpen] = useState(false);
  const [isTaskOpen, setIsTaskOpen] = useState(false);
  const { tenant, user } = useAuth();
  const queryClient = useQueryClient();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const projectForm = useForm<z.input<typeof projectSchema>, unknown, ProjectFormData>({ resolver: zodResolver(projectSchema) });
  const taskForm = useForm<TaskFormData>({ resolver: zodResolver(taskSchema), defaultValues: { priority: "medium" } });

  const openCreateProject = () => {
    projectForm.reset();
    projectForm.setValue("startDate", new Date().toISOString().split("T")[0]);
    setIsProjectOpen(true);
  };

  const openCreateTask = () => {
    taskForm.reset({ priority: "medium" });
    taskForm.setValue("dueDate", (() => { const d = new Date(); d.setDate(d.getDate() + 7); return d.toISOString().split("T")[0]; })());
    setIsTaskOpen(true);
  };

  const { data: projects = [], isLoading } = useQuery({
    queryKey: ["projects"],
    queryFn: async () => { const { data, error } = await supabase.from("projects").select("*").is("deleted_at", null).order("created_at", { ascending: false });
    if (error) throw error; return data; },
    enabled: !!tenant,
    staleTime: 30_000,
  });
  const { data: tasks = [] } = useQuery({
    queryKey: ["tasks"],
    queryFn: async () => { const { data, error } = await supabase.from("tasks").select("*, projects(name)").order("created_at", { ascending: false });
    if (error) throw error; return data as Task[]; },
    enabled: !!tenant,
    staleTime: 30_000,
  });

  const createProjectMutation = useMutation({
    mutationFn: async (data: ProjectFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const proj = await insertMutation("projects", { tenant_id: tenant.id, name: data.name, description: data.description || null, start_date: data.startDate || null, deadline: data.deadline || null, budget: data.budget || null, created_by: user.id }, { select: "id", single: true }); const error = null;
      logAuditAction(tenant.id, user.id, "created", "project", proj.id, null, { name: data.name });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["projects"] }); setIsProjectOpen(false); projectForm.reset(); reportSaveSuccess("Project", "created"); },
    onError: (e) => reportSaveError(e, { entity: "project", verb: "create" }),
  });

  const createTaskMutation = useMutation({
    mutationFn: async (data: TaskFormData) => {
      if (!tenant || !user) throw new Error("Not authenticated");
      const task = await insertMutation("tasks", { tenant_id: tenant.id, project_id: data.projectId, title: data.title, description: data.description || null, priority: data.priority, due_date: data.dueDate || null, created_by: user.id }, { select: "id, title", single: true }); const error2 = null;
      logAuditAction(tenant.id, user.id, "created", "task", task.id, null, { title: task.title });
      triggerWorkflow("task_created", tenant.id, { id: task.id, title: task.title }, user.id);
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["tasks"] }); setIsTaskOpen(false); taskForm.reset(); reportSaveSuccess("Task", "created"); },
    onError: (e) => reportSaveError(e, { entity: "task", verb: "create" }),
  });

  const updateStatusMutation = useMutation({
    mutationFn: async ({ taskId, newStatus }: { taskId: string; newStatus: string }) => {
      await updateMutation("tasks", taskId, { status: newStatus as any });
      if (newStatus === "done" && tenant && user) {
        const task = tasks.find((t) => t.id === taskId);
        logAuditAction(tenant.id, user.id, "completed", "task", taskId, null, { title: task?.title });
        triggerWorkflow("task_completed", tenant.id, { id: taskId, title: task?.title }, user.id);
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      const stageName = taskStages.find((s) => s.value === variables.newStatus)?.name ?? variables.newStatus;
      toast.success(`Moved to ${stageName}`);
    },
    onError: (e) => reportSaveError(e, { entity: "task", verb: "move" }),
  });

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const taskId = active.id as string;
    const overId = over.id as string;

    // Check if dropped on a stage column (droppable)
    const targetStage = taskStages.find((s) => s.value === overId);
    if (targetStage) {
      const task = tasks.find((t) => t.id === taskId);
      if (task && task.status !== targetStage.value) {
        updateStatusMutation.mutate({ taskId, newStatus: targetStage.value });
      }
      return;
    }
    // Dropped on another task card — find which stage that card belongs to
    const targetTask = tasks.find((t) => t.id === overId);
    if (targetTask) {
      const task = tasks.find((t) => t.id === taskId);
      if (task && task.status !== targetTask.status) {
        updateStatusMutation.mutate({ taskId, newStatus: targetTask.status });
      }
    }
  };

  if (isLoading) return <div className="flex items-center justify-center h-64"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const hasData = projects.length > 0 || tasks.length > 0;

  return (
    <div className="space-y-6">
      <ModuleHeader
        moduleId="projects"
        title="Projects"
        description="Projects, tasks & Kanban boards"
        actions={<>
          <Dialog open={isProjectOpen} onOpenChange={setIsProjectOpen}>
            <DialogTrigger asChild><Button variant="outline" size="sm" onClick={openCreateProject}><Plus className="h-4 w-4 mr-1" /> New Project</Button></DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Create Project</DialogTitle></DialogHeader>
              <form onSubmit={projectForm.handleSubmit((d) => createProjectMutation.mutate(d))} className="space-y-4">
                <div className="space-y-2"><Label htmlFor="project-name">Name *</Label><Input {...projectForm.register("name")} {...fieldA11y(projectForm.formState.errors, "name", "project-name")} />{projectForm.formState.errors.name && <p id={errorId("project-name")} className="text-xs text-destructive">{projectForm.formState.errors.name.message}</p>}</div>
                <div className="space-y-2"><Label>Description</Label><Textarea {...projectForm.register("description")} /></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2"><Label htmlFor="project-start">Start Date</Label><Input type="date" {...projectForm.register("startDate")} {...fieldA11y(projectForm.formState.errors, "startDate", "project-start")} /></div>
                  <div className="space-y-2"><Label htmlFor="project-deadline">Deadline</Label><Input type="date" {...projectForm.register("deadline")} {...fieldA11y(projectForm.formState.errors, "deadline", "project-deadline")} />{projectForm.formState.errors.deadline && <p id={errorId("project-deadline")} className="text-xs text-destructive">{projectForm.formState.errors.deadline.message}</p>}</div>
                </div>
                <div className="space-y-2"><Label htmlFor="project-budget">Budget ($)</Label><Input type="number" min="0" {...projectForm.register("budget")} {...fieldA11y(projectForm.formState.errors, "budget", "project-budget")} />{projectForm.formState.errors.budget && <p id={errorId("project-budget")} className="text-xs text-destructive">{projectForm.formState.errors.budget.message}</p>}</div>
                <div className="flex justify-end gap-2 pt-2"><Button type="button" variant="outline" onClick={() => setIsProjectOpen(false)}>Cancel</Button><Button type="submit" disabled={createProjectMutation.isPending}>{createProjectMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button></div>
              </form>
            </DialogContent>
          </Dialog>
          <Dialog open={isTaskOpen} onOpenChange={setIsTaskOpen}>
            <DialogTrigger asChild><Button size="sm" onClick={openCreateTask}><Plus className="h-4 w-4 mr-1" /> New Task</Button></DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Create Task</DialogTitle></DialogHeader>
              <form onSubmit={taskForm.handleSubmit((d) => createTaskMutation.mutate(d))} className="space-y-4">
                <div className="space-y-2"><Label htmlFor="task-title">Title *</Label><Input {...taskForm.register("title")} {...fieldA11y(taskForm.formState.errors, "title", "task-title")} />{taskForm.formState.errors.title && <p id={errorId("task-title")} className="text-xs text-destructive">{taskForm.formState.errors.title.message}</p>}</div>
                <div className="space-y-2"><Label>Description</Label><Textarea {...taskForm.register("description")} /></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2"><Label htmlFor="task-project">Project *</Label><Select onValueChange={(v) => taskForm.setValue("projectId", v, { shouldValidate: true })}><SelectTrigger {...fieldA11y(taskForm.formState.errors, "projectId", "task-project")}><SelectValue placeholder="Select project" /></SelectTrigger><SelectContent emptyText="No projects yet — create a project first">{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>{taskForm.formState.errors.projectId && <p id={errorId("task-project")} className="text-xs text-destructive">{taskForm.formState.errors.projectId.message}</p>}</div>
                  <div className="space-y-2"><Label>Priority</Label><Select defaultValue="medium" onValueChange={(v) => taskForm.setValue("priority", v as any)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="low">Low</SelectItem><SelectItem value="medium">Medium</SelectItem><SelectItem value="high">High</SelectItem><SelectItem value="urgent">Urgent</SelectItem></SelectContent></Select></div>
                </div>
                <div className="space-y-2"><Label>Due Date</Label><Input type="date" {...taskForm.register("dueDate")} /></div>
                <div className="flex justify-end gap-2 pt-2"><Button type="button" variant="outline" onClick={() => setIsTaskOpen(false)}>Cancel</Button><Button type="submit" disabled={createTaskMutation.isPending}>{createTaskMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Create</Button></div>
              </form>
            </DialogContent>
          </Dialog>
        </>}
      />

      {!hasData ? (
        <EmptyState
          icon={FolderKanban}
          title="No projects yet"
          description="Create a project and start adding tasks. Use the Kanban board to track progress visually."
          actionLabel="Create First Project"
          onAction={openCreateProject}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[{ label: "Projects", value: projects.length }, { label: "Total Tasks", value: tasks.length }, { label: "In Progress", value: tasks.filter((t) => t.status === "in_progress").length }, { label: "Completed", value: tasks.filter((t) => t.status === "done").length }].map((kpi) => (
              <Card key={kpi.label}><CardContent className="pt-6"><p className="text-sm text-muted-foreground">{kpi.label}</p><p className="text-2xl font-bold mt-1">{kpi.value}</p></CardContent></Card>
            ))}
          </div>

          <Tabs defaultValue="kanban">
            <TabsList className="w-full sm:w-auto"><TabsTrigger value="kanban">Task Board</TabsTrigger><TabsTrigger value="projects">Projects</TabsTrigger></TabsList>
            <TabsContent value="kanban">
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {taskStages.map((stage) => {
                    const stageTasks = tasks.filter((t) => t.status === stage.value);
                    return (
                      <div key={stage.value} className="space-y-3">
                        <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">{stage.name}</h3><Badge variant="secondary" className="text-xs">{stageTasks.length}</Badge></div>
                        <SortableContext items={stageTasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                          <DroppableColumn stageValue={stage.value}>
                            {stageTasks.map((task) => <DraggableTaskCard key={task.id} task={task} stageColor={stage.color} />)}
                            {stageTasks.length === 0 && <div className="flex items-center justify-center h-24 text-muted-foreground text-xs">No tasks</div>}
                          </DroppableColumn>
                        </SortableContext>
                      </div>
                    );
                  })}
                </div>
              </DndContext>
            </TabsContent>
            <TabsContent value="projects">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {projects.length === 0 ? <p className="text-muted-foreground col-span-full text-center py-8">No projects yet</p> : projects.map((p) => (
                  <Card key={p.id}><CardContent className="pt-6"><div className="flex items-start justify-between mb-2"><h3 className="font-semibold">{p.name}</h3><Badge className={projectStatusColors[p.status] || ""}>{p.status.replace("_", " ")}</Badge></div>{p.description && <p className="text-sm text-muted-foreground mb-3 line-clamp-2">{p.description}</p>}<div className="flex items-center gap-4 text-xs text-muted-foreground">{p.deadline && <span>Due: {new Date(p.deadline).toLocaleDateString()}</span>}</div>
                  {p.status === "active" && (
                    <Button size="sm" variant="outline" className="mt-3" onClick={async () => {
                      try {
                        await updateMutation("projects", p.id, { status: "completed" as any });
                      } catch (err: any) {
                        toast.error(err?.message || "Failed to complete project");
                        return;
                      }
                      queryClient.invalidateQueries({ queryKey: ["projects"] });
                      if (tenant && user) {
                        onProjectCompleted(tenant.id, user.id, { id: p.id, name: p.name, partnerId: undefined, unbilledHours: 0, hourlyRate: 100, unbilledExpenses: 0 })
                          .catch((err) => console.warn("project→finance automation failed:", err));
                        logAuditAction(tenant.id, user.id, "completed", "project", p.id, null, { name: p.name });
                      }
                      toast.success("Project marked complete");
                    }}>Mark Complete</Button>
                  )}
                  </CardContent></Card>
                ))}
              </div>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
