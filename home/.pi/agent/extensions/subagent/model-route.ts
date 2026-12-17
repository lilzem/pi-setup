// Picks the model a subagent runs on, so the agents/*.md defaults never pin a provider the lead
// is not using. Order:
// 1. PI_SUBAGENT_MODEL_<AGENT> (agent name upper-cased, non-alphanumerics as _), e.g. PI_SUBAGENT_MODEL_SCOUT.
// 2. PI_SUBAGENT_MODEL for every agent.
// 3. The agent's frontmatter model, when it is "provider/id" or a bare id of the lead's provider family
//    (or of a family that cannot be told).
// 4. Otherwise undefined: the subagent inherits the lead's model and thinking level.

type Env = Record<string, string | undefined>;

const FAMILIES: [RegExp, string][] = [
	[/^claude\b/i, "anthropic"],
	[/^(?:gpt|chatgpt|o\d|codex)\b/i, "openai"],
	[/^deepseek\b/i, "deepseek"],
	[/^gemini\b/i, "google"],
];

export const familyOf = (modelId: string): string | null => FAMILIES.find(([pattern]) => pattern.test(modelId))?.[1] ?? null;

const providerPart = (model: string | undefined): string | null => {
	if (!model) return null;
	const slash = model.indexOf("/");
	return slash > 0 ? model.slice(0, slash) : null;
};

export const envKey = (agent: string): string => "PI_SUBAGENT_MODEL_" + agent.toUpperCase().replace(/[^A-Z0-9]/g, "_");

export function resolveAgentModel(agent: string, agentModel: string | undefined, leadModel: string | undefined, env: Env = process.env): string | undefined {
	const override = env[envKey(agent)] || env.PI_SUBAGENT_MODEL;
	if (override) return override;
	if (!agentModel) return undefined;
	if (providerPart(agentModel)) return agentModel;
	const leadProvider = providerPart(leadModel);
	const family = familyOf(agentModel);
	if (!leadProvider || !family || family === leadProvider) return agentModel;
	return undefined;
}
