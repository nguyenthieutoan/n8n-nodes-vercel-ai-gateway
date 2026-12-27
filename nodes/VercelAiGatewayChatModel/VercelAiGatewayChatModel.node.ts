import type { ChatOpenAI as ChatOpenAIType, ClientOptions } from '@langchain/openai';
import {
	NodeConnectionTypes,
	type ILoadOptionsFunctions,
	type INodeListSearchResult,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';
import {
	buildVercelGatewayPayload,
	createVercelGatewayFetch,
	extractModelId,
	getAiUtilities,
	loadVercelModelEndpoints,
	normalizeBaseUrl,
	requireN8nDependency,
	searchVercelModels,
	type CacheControlConfig,
	type CachingStrategy,
	type VercelCredentials,
} from '../shared/vercelGatewayHelpers';

const DEFAULT_FALLBACK_CHAT_MODELS = [
	{ id: 'anthropic/claude-sonnet-4.6', name: 'Anthropic: Claude Sonnet 4.6' },
	{ id: 'google/gemini-2.5-flash', name: 'Google: Gemini 2.5 Flash' },
	{ id: 'openai/gpt-4o', name: 'OpenAI: GPT-4o' },
];

export class VercelAiGatewayChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Vercel AI Gateway Chat Model',
		name: 'lmChatVercelAiGatewayPro',
		icon: { light: 'file:vercel.svg', dark: 'file:vercel.dark.svg' },
		group: ['transform'],
		version: [1],
		description:
			'Vercel AI Gateway Chat Model with Prompt Caching, Session Affinity, Provider Routing & Pinning, Model Fallbacks, and ZDR compliance',
		defaults: {
			name: 'Vercel AI Gateway Chat Model',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Language Models', 'Root Nodes'],
				'Language Models': ['Chat Models (Recommended)'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://vercel.com/docs/ai-gateway/models-and-providers/automatic-caching',
					},
				],
			},
		},

		inputs: [],

		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'vercelAiGatewayCommunityApi',
				required: true,
			},
		],
		properties: [
			{
				displayName:
					'If using JSON response format, you must include the word "json" in the prompt in your chain or agent.',
				name: 'notice',
				type: 'notice',
				default: '',
				displayOptions: {
					show: {
						'/options.responseFormat': ['json_object'],
					},
				},
			},
			{
				displayName: 'Model',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'anthropic/claude-sonnet-4.6' },
				required: true,
				description:
					'The Vercel AI Gateway model to use (or enter a custom model ID / virtual model vmc/<slug>)',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchModels',
							searchable: true,
						},
					},
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						placeholder: 'anthropic/claude-sonnet-4.6',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '.*',
									errorMessage: 'Not a valid model ID',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				placeholder: 'Add Option',
				description: 'Additional options for prompt caching, provider routing, compliance, and generation',
				type: 'collection',
				default: {},
				options: [
					// Prompt Caching & Session Affinity
					{
						displayName: 'Prompt Caching Strategy',
						name: 'cachingStrategy',
						type: 'options',
						default: 'auto',
						description:
							'Control how prompt caching is applied to lower token costs and latency on repeated prompts',
						options: [
							{
								name: 'Gateway Auto (Recommended)',
								value: 'auto',
								description:
									'Sets caching:"auto". Automatically injects breakpoints on Anthropic/MiniMax/Alibaba and lets OpenAI/Google/DeepSeek cache implicitly.',
							},
							{
								name: 'Explicit Breakpoint (System Message Only)',
								value: 'manual_system',
								description:
									'Injects explicit cache_control breakpoints on system messages. Supports 1-hour extended TTL on Anthropic.',
							},
							{
								name: 'Explicit Breakpoints (System + Last User)',
								value: 'manual_system_and_user',
								description:
									'Injects cache_control on system messages and the last user turn for multi-turn agent loops.',
							},
							{
								name: 'Both (Gateway Auto + Explicit System)',
								value: 'auto_and_manual',
								description: 'Combines gateway auto caching with explicit system message cache_control',
							},
							{
								name: 'Disabled',
								value: 'off',
								description: 'Disable gateway caching injection (implicit provider caching may still apply)',
							},
						],
					},
					{
						displayName: 'Cache TTL (Explicit Breakpoints)',
						name: 'cacheTtl',
						type: 'options',
						default: '5m',
						description: 'Retention duration for explicit cache breakpoints on supported Anthropic models',
						options: [
							{
								name: '5 Minutes (Default)',
								value: '5m',
								description: 'Standard ephemeral cache lifetime',
							},
							{
								name: '1 Hour (Extended)',
								value: '1h',
								description: 'Extended 1-hour cache lifetime for long-running agents (higher write cost on Anthropic)',
							},
						],
					},
					{
						displayName: 'Session ID (Cache Affinity)',
						name: 'sessionId',
						type: 'string',
						default: '',
						placeholder: '={{ $json.sessionId }}',
						description:
							'Stable session identifier sent as x-session-id and providerOptions.gateway.sessionId to keep conversations pinned to the warm cache provider',
					},
					{
						displayName: 'Session Affinity',
						name: 'sessionAffinity',
						type: 'boolean',
						default: true,
						description:
							'Whether AI Gateway should keep requests in a session pinned to the provider holding its prompt cache',
					},
					// Provider Routing & Fallbacks
					{
						displayName: 'Provider / Endpoint',
						name: 'providerEndpoint',
						type: 'options',
						typeOptions: {
							loadOptionsMethod: 'getProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: '',
						description:
							'Select a specific upstream provider serving this model (displays live pricing, cache read/write cost, TTFT, throughput, ZDR & No-Training badges)',
					},
					{
						displayName: 'Provider Selection Behavior',
						name: 'providerPinningMode',
						type: 'options',
						default: 'prefer_order',
						description: 'Whether the selected provider is preferred with failover or strictly locked',
						options: [
							{
								name: 'Prefer First (Soft Order + Failover)',
								value: 'prefer_order',
								description: 'Adds provider to order list; fails over to other healthy providers if unavailable',
							},
							{
								name: 'Lock Strictly (Hard Only - No Failover)',
								value: 'strict_only',
								description: 'Adds provider to only allowlist; request fails if this provider is unavailable',
							},
						],
					},
					{
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'bedrock, anthropic, vertexAnthropic',
						description: 'Comma-separated list of provider slugs to try first (soft preference)',
					},
					{
						displayName: 'Restrict Providers (Only)',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'anthropic, bedrock',
						description: 'Comma-separated hard allowlist of provider slugs. Never fails over outside this list.',
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'openai/gpt-4o-mini, google/gemini-2.5-flash',
						description: 'Comma-separated backup models tried automatically if the primary model fails',
					},
					{
						displayName: 'Provider Sort',
						name: 'providerSort',
						type: 'options',
						default: 'default',
						description: 'Sort eligible providers by estimated cost, time-to-first-token, or throughput',
						options: [
							{ name: 'Default (Health & Priority)', value: 'default' },
							{ name: 'Lowest Cost (cost)', value: 'cost' },
							{ name: 'Lowest Latency / TTFT (ttft)', value: 'ttft' },
							{ name: 'Highest Throughput / TPS (tps)', value: 'tps' },
						],
					},
					// Compliance & Filtering
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zeroDataRetention',
						type: 'boolean',
						default: false,
						description: 'Whether to restrict routing strictly to ZDR-compliant providers',
					},
					{
						displayName: 'Disallow Prompt Training',
						name: 'disallowPromptTraining',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to providers with strict no-training agreements',
					},
					{
						displayName: 'Provider Headquarters',
						name: 'headquarters',
						type: 'string',
						default: '',
						placeholder: 'US, GB, DE  or  !CN',
						description: 'Comma-separated ISO country codes (or prefix all with ! to exclude countries)',
					},
					{
						displayName: 'Required Model Capabilities (has)',
						name: 'requiredCapabilities',
						type: 'multiOptions',
						default: [],
						description: 'Require provider endpoints supporting all selected capabilities',
						options: [
							{ name: 'Implicit Caching', value: 'implicit-caching' },
							{ name: 'Reasoning', value: 'reasoning' },
							{ name: 'Structured Output', value: 'structured-output' },
							{ name: 'Tool Use', value: 'tool-use' },
							{ name: 'Vision', value: 'vision' },
							{ name: 'Free Inference', value: 'free' },
						],
					},
					// Observability & BYOK
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						placeholder: '={{ $json.userId }}',
						description: 'Track spend and usage by end-user in Vercel AI Gateway reports',
					},
					{
						displayName: 'Observability Tags',
						name: 'tags',
						type: 'string',
						default: '',
						placeholder: 'team:agent, env:prod',
						description: 'Comma-separated tags for filtering Vercel AI Gateway logs and spend',
					},
					{
						displayName: 'Safety Identifier',
						name: 'safetyIdentifier',
						type: 'string',
						default: '',
						placeholder: 'usr_hash_abc',
						description: 'Opaque end-user hash (max 64 chars) for provider safety tracking without PII',
					},
					{
						displayName: 'Provider Timeouts (BYOK JSON)',
						name: 'providerTimeoutsJson',
						type: 'string',
						default: '',
						placeholder: '{"openai": 15000}',
						description: 'JSON object mapping BYOK provider slugs to timeout in milliseconds for fast failover',
					},
					{
						displayName: 'BYOK Credentials (JSON)',
						name: 'byokJson',
						type: 'string',
						default: '',
						placeholder: '{"anthropic": [{"apiKey": "..."}]}',
						description: 'Optional JSON object for per-request BYOK provider credentials',
					},
					// Standard LLM Sampling & Transport
					{
						displayName: 'Reasoning Effort',
						name: 'reasoningEffort',
						type: 'options',
						default: 'default',
						description: 'Control reasoning effort on supported reasoning models',
						options: [
							{ name: 'Default (Model Default)', value: 'default' },
							{ name: 'None', value: 'none' },
							{ name: 'Minimal', value: 'minimal' },
							{ name: 'Low', value: 'low' },
							{ name: 'Medium', value: 'medium' },
							{ name: 'High', value: 'high' },
							{ name: 'Extra High (xhigh)', value: 'xhigh' },
							{ name: 'Max', value: 'max' },
						],
					},
					{
						displayName: 'Sampling Temperature',
						name: 'temperature',
						default: 0.7,
						typeOptions: { maxValue: 2, minValue: 0, numberPrecision: 1 },
						description:
							'Controls randomness: lowering results in less random completions',
						type: 'number',
					},
					{
						displayName: 'Maximum Number of Tokens',
						name: 'maxTokens',
						default: -1,
						description: 'The maximum number of tokens to generate (-1 lets the provider decide)',
						type: 'number',
					},
					{
						displayName: 'Top P',
						name: 'topP',
						default: 1,
						typeOptions: { maxValue: 1, minValue: 0, numberPrecision: 2 },
						description: 'Controls diversity via nucleus sampling',
						type: 'number',
					},
					{
						displayName: 'Frequency Penalty',
						name: 'frequencyPenalty',
						default: 0,
						typeOptions: { maxValue: 2, minValue: -2, numberPrecision: 1 },
						description: 'Positive values penalize new tokens based on their existing frequency',
						type: 'number',
					},
					{
						displayName: 'Presence Penalty',
						name: 'presencePenalty',
						default: 0,
						typeOptions: { maxValue: 2, minValue: -2, numberPrecision: 1 },
						description: 'Positive values penalize new tokens based on whether they appear so far',
						type: 'number',
					},
					{
						displayName: 'Response Format',
						name: 'responseFormat',
						default: 'text',
						type: 'options',
						options: [
							{ name: 'Text', value: 'text', description: 'Regular text response' },
							{
								name: 'JSON',
								value: 'json_object',
								description: 'Enables JSON mode, guaranteeing valid JSON output on supported models',
							},
						],
					},
					{
						displayName: 'Timeout',
						name: 'timeout',
						default: 360000,
						description: 'Maximum amount of time a request is allowed to take in milliseconds',
						type: 'number',
					},
					{
						displayName: 'Max Retries',
						name: 'maxRetries',
						default: 2,
						description: 'Maximum number of retries to attempt on transient failures',
						type: 'number',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				return searchVercelModels(this, {
					modelType: 'language',
					filter,
					fallbackModels: DEFAULT_FALLBACK_CHAT_MODELS,
				});
			},
		},
		loadOptions: {
			async getProviders(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return loadVercelModelEndpoints(this);
			},
		},
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = (await this.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);
		const modelName = extractModelId(this.getNodeParameter('model', itemIndex));
		const options = (this.getNodeParameter('options', itemIndex, {}) as Record<string, any>) || {};

		const cacheConfig: CacheControlConfig = {
			strategy: (options.cachingStrategy as CachingStrategy) || 'auto',
			ttl: (options.cacheTtl as '5m' | '1h') || '5m',
		};

		const compiled = buildVercelGatewayPayload(options, cacheConfig, credentials.defaultSessionId);

		const modelKwargs: Record<string, unknown> = {};
		if (options.responseFormat && options.responseFormat !== 'text') {
			modelKwargs.response_format = { type: options.responseFormat };
		}

		const configuration: ClientOptions = {
			baseURL: baseUrl,
			fetch: createVercelGatewayFetch(globalThis.fetch, compiled, cacheConfig) as any,
		};

		const modelConfig: Record<string, any> = {
			apiKey: credentials.apiKey,
			model: modelName,
			maxRetries: options.maxRetries ?? 2,
			configuration,
		};

		if (options.temperature !== undefined) modelConfig.temperature = options.temperature;
		if (options.maxTokens !== undefined && options.maxTokens !== -1) modelConfig.maxTokens = options.maxTokens;
		if (options.topP !== undefined) modelConfig.topP = options.topP;
		if (options.frequencyPenalty !== undefined) modelConfig.frequencyPenalty = options.frequencyPenalty;
		if (options.presencePenalty !== undefined) modelConfig.presencePenalty = options.presencePenalty;
		if (options.timeout !== undefined) modelConfig.timeout = options.timeout;
		if (Object.keys(modelKwargs).length > 0) modelConfig.modelKwargs = modelKwargs;

		const aiUtilities = getAiUtilities();
		if (aiUtilities && aiUtilities.N8nLlmTracing) {
			modelConfig.callbacks = [new aiUtilities.N8nLlmTracing(this)];
		}

		const { ChatOpenAI } = requireN8nDependency('@langchain/openai');
		const model = new ChatOpenAI(modelConfig) as ChatOpenAIType;

		return {
			response: model,
		};
	}
}
