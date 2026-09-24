import { AIChat } from "@/components/AIChat";
import { ModuleHeader } from "@/components/ModuleHeader";

const AI = () => (
  <div className="space-y-6">
    <ModuleHeader moduleId="ai" title="AI Assistant" description="AI-powered care intelligence powered by ProtectorCare" />
    <AIChat />
  </div>
);

export default AI;
