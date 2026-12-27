import type { Document as DocumentType } from '@langchain/core/documents';
import {
	NodeConnectionTypes,
	type ILoadOptionsFunctions,
	type INodeListSearchResult,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';
import {
	buildVercelGatewayPayload,
	extractModelId,
	getAiUtilities,
	normalizeBaseUrl,
	requireN8nDependency,
	searchVercelModels,
	type VercelCredentials,
} from '../shared/vercelGatewayHelpers';

const DEFAULT_FALLBACK_RERANK_MODELS = [
	{ id: 'cohere/rerank-v3.5', name: 'Cohere: Rerank v3.5' },
	{ id: 'cohere/rerank-v4-pro', name: 'Cohere: Rerank v4 Pro' },
	{ id: 'voyage/rerank-3-lite', name: 'Voyage: Rerank 3 Lite' },
	{ id: 'voyage/rerank-3', name: 'Voyage: Rerank 3' },
];

export interface RerankCompressorConfig {
	apiKey: string;
	baseUrl: string;
	model: string;
	topN?: number;
	maxTokensPerDoc?: number;
	providerOptions?: Record<string, unknown>;
	headers?: Record<string, string>;
}

export function createVercelRerankerCompressor(config: RerankCompressorConfig) {
	const { BaseDocumentCompressor } = requireN8nDependency('@langchain/core/retrievers/document_compressors');
	const { Document } = requireN8nDependency('@langchain/core/documents');

	class VercelRerankerCompressor extends BaseDocumentCompressor {
		async compressDocuments(documents: DocumentType[], query: string): Promise<DocumentType[]> {
			if (!documents || documents.length === 0) return [];
			if (!query || !query.trim()) {
				return config.topN && config.topN > 0 ? documents.slice(0, config.topN) : documents;
			}

			const body: Record<string, unknown> = {
				model: config.model,
				query,
				documents: documents.map((doc) => doc.pageContent),
			};

			if (config.topN && config.topN > 0) {
				body.top_n = config.topN;
			}
			if (config.maxTokensPerDoc && config.maxTokensPerDoc > 0) {
				body.max_tokens_per_doc = config.maxTokensPerDoc;
			}
			if (config.providerOptions && Object.keys(config.providerOptions).length > 0) {
				body.providerOptions = config.providerOptions;
			}

			const response = await fetch(`${config.baseUrl}/rerank`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${config.apiKey}`,
					'Content-Type': 'application/json',
					...(config.headers || {}),
				},
				body: JSON.stringify(body),
			});

			if (!response.ok) {
				const errText = await response.text();
				throw new Error(`Vercel AI Gateway Rerank API Error (${response.status}): ${errText}`);
			}

			const result = (await response.json()) as {
				results?: Array<{ index: number; relevance_score: number }>;
				data?: Array<{ index: number; relevance_score: number }>;
			};

			const items = result.results || result.data || [];
			return items
				.filter((item) => documents[item.index] !== undefined)
				.map((item) => {
					const originalDoc = documents[item.index];
					return new Document({
						pageContent: originalDoc.pageContent,
						metadata: {
							...originalDoc.metadata,
							relevanceScore: item.relevance_score,
						},
					});
				});
		}
	}

	return new VercelRerankerCompressor();
}

export class RerankerVercelAiGateway implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Vercel AI Gateway Reranker',
		name: 'rerankerVercelAiGateway',
		icon: { light: 'file:vercel.svg', dark: 'file:vercel.dark.svg' },
		group: ['transform'],
		version: 1,
		description: 'Use Vercel AI Gateway native Cohere-compatible Rerank API (/v1/rerank) to reorder documents by relevance',
		defaults: {
			name: 'Vercel AI Gateway Reranker',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Rerankers'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://vercel.com/docs/ai-gateway/sdks-and-apis/cohere-rerank',
					},
				],
			},
		},
		inputs: [],
		outputs: [NodeConnectionTypes.AiReranker],
		outputNames: ['Compressor'],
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
				default: { mode: 'list', value: 'cohere/rerank-v3.5' },
				required: true,
				description: 'The Vercel AI Gateway reranking model to use',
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
						placeholder: 'cohere/rerank-v3.5',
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
				description: 'Reranking parameters and gateway compliance controls',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Top N',
						name: 'topN',
						type: 'number',
						default: 0,
						description: 'Maximum number of top-ranked documents to return (0 returns all documents)',
					},
					{
						displayName: 'Max Tokens Per Document',
						name: 'maxTokensPerDoc',
						type: 'number',
						default: 0,
						description: 'Truncate long documents to this token limit before scoring (0 uses model default)',
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'cohere/rerank-v4-fast, voyage/rerank-3-lite',
						description: 'Comma- or newline-separated backup rerank models tried automatically if the primary model fails',
					},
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
						description: 'Whether to route only to providers that do not train on prompt data',
					},
					{
						displayName: 'Observability Tags',
						name: 'tags',
						type: 'string',
						default: '',
						placeholder: 'pipeline:rag, env:prod',
						description: 'Comma-separated tags for Vercel AI Gateway observability',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						description: 'End-user identifier for usage tracking',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				return searchVercelModels(this, {
					modelType: 'reranking',
					filter,
					fallbackModels: DEFAULT_FALLBACK_RERANK_MODELS,
				});
			},
		},
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const credentials = (await this.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);
		const modelName = extractModelId(this.getNodeParameter('model', itemIndex));
		const options = (this.getNodeParameter('options', itemIndex, {}) as Record<string, any>) || {};

		const compiled = buildVercelGatewayPayload(options, undefined, credentials.defaultSessionId);
		const providerOptions = Object.keys(compiled.gateway).length > 0 ? { gateway: compiled.gateway } : undefined;

		const compressor = createVercelRerankerCompressor({
			apiKey: credentials.apiKey,
			baseUrl,
			model: modelName,
			topN: options.topN,
			maxTokensPerDoc: options.maxTokensPerDoc,
			providerOptions,
			headers: compiled.headers,
		});

		const aiUtilities = getAiUtilities();
		const wrapped =
			aiUtilities && typeof aiUtilities.logWrapper === 'function'
				? aiUtilities.logWrapper(compressor, this)
				: compressor;

		return {
			response: wrapped,
		};
	}
}
