import type { OpenAIEmbeddings as OpenAIEmbeddingsType } from '@langchain/openai';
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
	type VercelCredentials,
} from '../shared/vercelGatewayHelpers';

const DEFAULT_FALLBACK_EMBEDDING_MODELS = [
	{ id: 'openai/text-embedding-3-small', name: 'OpenAI: Text Embedding 3 Small' },
	{ id: 'openai/text-embedding-3-large', name: 'OpenAI: Text Embedding 3 Large' },
	{ id: 'cohere/embed-v4.0', name: 'Cohere: Embed v4.0' },
	{ id: 'alibaba/qwen3-embedding-8b', name: 'Alibaba: Qwen3 Embedding 8B' },
];

export class EmbeddingsVercelAiGateway implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Vercel AI Gateway Embeddings',
		name: 'embeddingsVercelAiGateway',
		icon: { light: 'file:vercel.svg', dark: 'file:vercel.dark.svg' },
		group: ['transform'],
		version: 1,
		description: 'Generate vector embeddings using any embedding model via Vercel AI Gateway',
		defaults: {
			name: 'Vercel AI Gateway Embeddings',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Embeddings'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-chat-completions',
					},
				],
			},
		},
		inputs: [],
		outputs: [NodeConnectionTypes.AiEmbedding],
		outputNames: ['Embeddings'],
		credentials: [
			{
				name: 'vercelAiGatewayCommunityApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Model',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'openai/text-embedding-3-small' },
				required: true,
				description: 'The Vercel AI Gateway model to use for generating embeddings',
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
						placeholder: 'openai/text-embedding-3-small',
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
				description: 'Additional options for embedding dimensions, batching, and gateway routing',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Dimensions',
						name: 'dimensions',
						type: 'number',
						default: 0,
						description: 'The number of dimensions the resulting output embeddings should have (0 uses model default)',
					},
					{
						displayName: 'Batch Size',
						name: 'batchSize',
						type: 'number',
						default: 512,
						description: 'Maximum number of documents to embed in each request',
					},
					{
						displayName: 'Strip New Lines',
						name: 'stripNewLines',
						type: 'boolean',
						default: true,
						description: 'Whether to strip newline characters from input text before embedding',
					},
					{
						displayName: 'Timeout',
						name: 'timeout',
						type: 'number',
						default: 60000,
						description: 'Maximum request timeout in milliseconds',
					},
					{
						displayName: 'Provider / Endpoint',
						name: 'providerEndpoint',
						type: 'options',
						typeOptions: {
							loadOptionsMethod: 'getProviders',
							loadOptionsDependsOn: ['model.value', 'model'],
						},
						default: '',
						description: 'Target a specific inference provider for this embedding model',
					},
					{
						displayName: 'Provider Selection Behavior',
						name: 'providerPinningMode',
						type: 'options',
						default: 'prefer_order',
						options: [
							{ name: 'Prefer First (Soft Order + Failover)', value: 'prefer_order' },
							{ name: 'Lock Strictly (Hard Only - No Failover)', value: 'strict_only' },
						],
						description: 'Whether the selected provider is preferred or strictly locked',
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'openai/text-embedding-3-large, cohere/embed-v4.0',
						description: 'Comma- or newline-separated backup embedding models tried automatically if the primary model fails',
					},
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zeroDataRetention',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to ZDR-compliant providers',
					},
					{
						displayName: 'Disallow Prompt Training',
						name: 'disallowPromptTraining',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to providers that do not train on data',
					},
					{
						displayName: 'Observability Tags',
						name: 'tags',
						type: 'string',
						default: '',
						placeholder: 'pipeline:rag, env:prod',
						description: 'Comma-separated tags for spend and usage tracking',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						description: 'End-user identifier for usage attribution',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				return searchVercelModels(this, {
					modelType: 'embedding',
					filter,
					fallbackModels: DEFAULT_FALLBACK_EMBEDDING_MODELS,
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

		const compiled = buildVercelGatewayPayload(options, undefined, credentials.defaultSessionId);
		const configuration: Record<string, unknown> = {
			baseURL: baseUrl,
		};

		if (Object.keys(compiled.gateway).length > 0 || Object.keys(compiled.headers).length > 0) {
			configuration.fetch = createVercelGatewayFetch(globalThis.fetch, compiled);
		}

		const embeddingsConfig: Record<string, any> = {
			apiKey: credentials.apiKey,
			model: modelName,
			configuration,
		};

		if (options.dimensions && options.dimensions > 0) embeddingsConfig.dimensions = options.dimensions;
		if (options.batchSize && options.batchSize > 0) embeddingsConfig.batchSize = options.batchSize;
		if (options.stripNewLines !== undefined) embeddingsConfig.stripNewLines = options.stripNewLines;
		if (options.timeout !== undefined) embeddingsConfig.timeout = options.timeout;

		const { OpenAIEmbeddings } = requireN8nDependency('@langchain/openai');
		const embeddings = new OpenAIEmbeddings(embeddingsConfig) as OpenAIEmbeddingsType;

		const aiUtilities = getAiUtilities();
		const wrapped =
			aiUtilities && typeof aiUtilities.logWrapper === 'function'
				? aiUtilities.logWrapper(embeddings, this)
				: embeddings;

		return {
			response: wrapped,
		};
	}
}
