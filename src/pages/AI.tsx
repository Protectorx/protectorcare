import { AIChat } from "@/components/AIChat";

const AI = () => (
  <div className="space-y-6">
    <div>
      <h1 className="text-2xl font-bold">AI Assistant</h1>
      <p className="text-muted-foreground text-sm mt-1">AI-powered care intelligence powered by ProtectorCare</p>
    </div>
    <AIChat />
  </div>
);

export default AI;
