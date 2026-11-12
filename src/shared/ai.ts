export type AIProvider = "openai" | "anthropic" | "openai-compatible";
export const aiProviders: { id: AIProvider; name: string; baseUrl: string }[] = [
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1" },
  { id: "openai-compatible", name: "OpenAI-compatible", baseUrl: "" },
];

export interface AIConfigurationStatus {
  configured: boolean;
  enabled: boolean;
  provider: AIProvider | null;
  model: string;
  baseUrl: string;
  apiKeyConfigured: boolean;
  updatedAt: string | null;
}

export interface AISource { label: string; url: string }
export interface AIAssistantAnswer {
  answer: string;
  provider: AIProvider;
  model: string;
  sources: AISource[];
}
