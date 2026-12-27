import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	NodeOperationError,
} from 'n8n-workflow';
import {
	applyCacheControlToMessages,
	buildVercelGatewayPayload,
	buildVercelMediaContent,
	extractMediaUrls,
	extractModelId,
	loadVercelModelEndpoints,
	normalizeBaseUrl,
	normalizeMessagesForVercelGateway,
	resolveAudioMime,
	resolveFileMime,
	resolveVideoMime,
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

export class VercelAiGateway implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Vercel AI Gateway',
		name: 'vercelAiGateway',
		icon: { light: 'file:vercel.svg', dark: 'file:vercel.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Unified action node for Vercel AI Gateway: chat, multimodal/PDF analysis, prompt caching, provider routing, and usage inspection',
		defaults: {
			name: 'Vercel AI Gateway',
		},
		inputs: ['main'],
		outputs: ['main'],
		credentials: [
			{
				name: 'vercelAiGatewayCommunityApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Chat / Generate Text',
						value: 'message',
						description: 'Generate text using any language model routed through Vercel AI Gateway',
						action: 'Generate text',
					},
					{
						name: 'Analyze Content (Multimodal & Documents)',
						value: 'analyze',
						description: 'Analyze PDFs, documents, images, audio, or video using a multimodal model',
						action: 'Analyze content',
					},
					{
						name: 'Get Credits Balance',
						value: 'getCredits',
						description: 'Check your Vercel AI Gateway credit balance and total spend',
						action: 'Get credits balance',
					},
					{
						name: 'Get Generation Details',
						value: 'getGeneration',
						description: 'Look up cost, latency, token usage, and cache hits for a generation ID',
						action: 'Get generation details',
					},
				],
				default: 'message',
			},
			{
				displayName: 'Generation ID',
				name: 'generationId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'gen_01J...',
				description: 'The generation ID (from completion response id or provider metadata) to inspect',
				displayOptions: {
					show: {
						operation: ['getGeneration'],
					},
				},
			},
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'anthropic/claude-sonnet-4.6' },
				required: true,
				description: 'Choose from the live Vercel AI Gateway catalog or enter a provider/model ID (or vmc/<slug>)',
				typeOptions: {
					loadOptionsDependsOn: ['operation'],
				},
				displayOptions: {
					show: {
						operation: ['message', 'analyze'],
					},
				},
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
				displayName: 'User Prompt',
				name: 'prompt',
				type: 'string',
				typeOptions: {
					rows: 3,
				},
				default: '',
				required: true,
				description: 'The text prompt or question to send to the model',
				displayOptions: {
					show: {
						operation: ['message', 'analyze'],
					},
				},
			},
			{
				displayName: 'Media Source',
				name: 'mediaSource',
				type: 'options',
				options: [
					{
						name: 'Binary Data',
						value: 'binary',
						description: 'Analyze binary file(s) from incoming items (PDF, DOCX, Images, Audio, Video)',
					},
					{
						name: 'Media / File URLs',
						value: 'urls',
						description: 'Analyze media or documents from URLs',
					},
					{
						name: 'Both (Binary & URLs)',
						value: 'both',
						description: 'Combine both binary files and media URLs',
					},
				],
				default: 'binary',
				description: 'Choose where the media or document content comes from',
				displayOptions: {
					show: {
						operation: ['analyze'],
					},
				},
			},
			{
				displayName: 'Content Type',
				name: 'contentType',
				type: 'options',
				options: [
					{
						name: 'Auto-Detect',
						value: 'auto',
						description: 'Automatically select File, Image, Audio, or Video based on MIME type or extension',
					},
					{
						name: 'File / Document (PDF, TXT, DOCX, XLSX, etc.)',
						value: 'file',
						description: 'Package as Vercel file content part (file.filename + file.file_data data URL)',
					},
					{
						name: 'Image (JPEG, PNG, WEBP, etc.)',
						value: 'image',
						description: 'Package as image_url content part',
					},
					{
						name: 'Audio (MP3, WAV, OGG, M4A, etc.)',
						value: 'audio',
						description: 'Package as Vercel file content part with audio MIME data URL (Vercel Chat Completions rejects input_audio)',
					},
					{
						name: 'Video (MP4, WEBM, MOV, etc.)',
						value: 'video',
						description: 'Package as Vercel file content part with video MIME data URL',
					},
				],
				default: 'auto',
				description: 'How to package the media/document content for Vercel AI Gateway',
				displayOptions: {
					show: {
						operation: ['analyze'],
					},
				},
			},
			{
				displayName: 'Include All Binaries',
				name: 'allBinaries',
				type: 'boolean',
				default: false,
				description: 'Whether to process all binary properties present in the input item',
				displayOptions: {
					show: {
						operation: ['analyze'],
						mediaSource: ['binary', 'both'],
					},
				},
			},
			{
				displayName: 'Binary Property',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				description:
					'Name of the binary property (or comma-separated list of properties) containing the file(s) to process',
				displayOptions: {
					show: {
						operation: ['analyze'],
					},
					hide: {
						mediaSource: ['urls'],
						allBinaries: [true],
					},
				},
			},
			{
				displayName: 'Media / File URLs',
				name: 'imageUrls',
				type: 'string',
				typeOptions: {
					rows: 3,
				},
				default: '',
				placeholder: 'https://example.com/image1.jpg, https://example.com/report.pdf',
				description:
					'URLs (newline-separated, JSON array, comma-separated, or single presigned URL) to analyze',
				displayOptions: {
					show: {
						operation: ['analyze'],
						mediaSource: ['urls', 'both'],
					},
				},
			},
			{
				displayName: 'URL Delivery Mode',
				name: 'urlDelivery',
				type: 'options',
				options: [
					{
						name: 'Direct URL',
						value: 'direct',
						description: 'Pass the URL directly in the payload',
					},
					{
						name: 'Download & Send as Base64',
						value: 'download',
						description: 'Download the file/media from URL first and send as Base64 data (recommended for PDFs and private/presigned URLs)',
					},
				],
				default: 'direct',
				description: 'How to deliver media from URLs to Vercel AI Gateway',
				displayOptions: {
					show: {
						operation: ['analyze'],
						mediaSource: ['urls', 'both'],
					},
				},
			},
			{
				displayName: 'System Prompt',
				name: 'systemPrompt',
				type: 'string',
				typeOptions: {
					rows: 2,
				},
				default: '',
				description: 'Optional system prompt to guide model behavior',
				displayOptions: {
					show: {
						operation: ['message', 'analyze'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						operation: ['message', 'analyze'],
					},
				},
				options: [
					// Generation
					{
						displayName: 'Temperature',
						name: 'temperature',
						type: 'number',
						typeOptions: {
							minValue: 0,
							maxValue: 2,
							numberPrecision: 1,
						},
						default: 0.7,
						description: 'Controls randomness: lower values make responses more deterministic',
					},
					{
						displayName: 'Max Tokens',
						name: 'maxTokens',
						type: 'number',
						default: 2048,
						description: 'The maximum number of tokens to generate in the completion',
					},
					{
						displayName: 'Top P',
						name: 'topP',
						type: 'number',
						typeOptions: {
							minValue: 0,
							maxValue: 1,
							numberPrecision: 2,
						},
						default: 1,
						description: 'Controls diversity via nucleus sampling',
					},
					{
						displayName: 'Response Format',
						name: 'responseFormat',
						type: 'options',
						options: [
							{ name: 'Text', value: 'text' },
							{ name: 'JSON Object', value: 'json_object' },
						],
						default: 'text',
						description: 'Force output format when supported by the model',
					},
					{
						displayName: 'Reasoning Effort',
						name: 'reasoningEffort',
						type: 'options',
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
						default: 'default',
						description: 'Control thinking/reasoning effort for supported reasoning models',
					},
					// Prompt Caching
					{
						displayName: 'Prompt Caching',
						name: 'cachingStrategy',
						type: 'options',
						default: 'auto',
						description:
							'Enable prompt caching to cut repeated prefix costs and latency across Anthropic, OpenAI, Google, MiniMax, and DeepSeek',
						options: [
							{
								name: 'Gateway Auto (Recommended)',
								value: 'auto',
								description: 'Sends caching:"auto" so Vercel Gateway manages cache breakpoints automatically',
							},
							{
								name: 'Explicit Breakpoint (System Message)',
								value: 'manual_system',
								description: 'Injects cache_control breakpoint on the system message (supports 1h TTL)',
							},
							{
								name: 'Explicit Breakpoints (System + Last User)',
								value: 'manual_system_and_user',
								description: 'Injects cache_control breakpoints on system message and final user message',
							},
							{
								name: 'Both (Gateway Auto + Explicit System)',
								value: 'auto_and_manual',
								description: 'Combines gateway auto caching with explicit system breakpoint',
							},
							{
								name: 'Disabled',
								value: 'off',
								description: 'Do not inject prompt caching hints',
							},
						],
					},
					{
						displayName: 'Cache TTL (Explicit Mode)',
						name: 'cacheTtl',
						type: 'options',
						default: '5m',
						description: 'Cache retention lifetime for explicit Anthropic breakpoints',
						options: [
							{ name: '5 Minutes (Default)', value: '5m' },
							{ name: '1 Hour (Extended)', value: '1h' },
						],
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
						description: 'Target a specific inference provider serving this model (with live pricing, ZDR, and cache indicators)',
					},
					{
						displayName: 'Provider Selection Behavior',
						name: 'providerPinningMode',
						type: 'options',
						default: 'prefer_order',
						description: 'Whether the chosen provider is a soft preference (with failover) or a strict lock',
						options: [
							{
								name: 'Prefer First (Soft Order + Failover)',
								value: 'prefer_order',
								description: 'Adds the selected provider to providerOptions.gateway.order (fails over if down)',
							},
							{
								name: 'Lock Strictly (Hard Only - No Failover)',
								value: 'strict_only',
								description: 'Adds the selected provider to providerOptions.gateway.only (fails if unavailable)',
							},
						],
					},
					{
						displayName: 'Custom Provider Order',
						name: 'customProviderOrder',
						type: 'string',
						default: '',
						placeholder: 'bedrock, anthropic, vertexAnthropic',
						description: 'Comma-separated list of provider slugs to try in order (soft preference)',
					},
					{
						displayName: 'Restrict Providers (Only)',
						name: 'customProvidersOnly',
						type: 'string',
						default: '',
						placeholder: 'anthropic, bedrock',
						description: 'Comma-separated allowlist of provider slugs. Requests never fail over outside this list.',
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'anthropic/claude-sonnet-4.6, google/gemini-2.5-flash',
						description: 'Comma-separated backup models tried automatically in order if the primary model fails',
					},
					{
						displayName: 'Provider Sort',
						name: 'providerSort',
						type: 'options',
						default: 'default',
						description: 'Dynamically rank healthy providers by cost, latency, or throughput',
						options: [
							{ name: 'Default (Health & Priority)', value: 'default' },
							{ name: 'Lowest Cost (cost)', value: 'cost' },
							{ name: 'Fastest First Token (ttft)', value: 'ttft' },
							{ name: 'Highest Throughput (tps)', value: 'tps' },
						],
					},
					// Compliance & Privacy
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zeroDataRetention',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to providers with strict Zero Data Retention agreements',
					},
					{
						displayName: 'Disallow Prompt Training',
						name: 'disallowPromptTraining',
						type: 'boolean',
						default: false,
						description: 'Whether to route only to providers that guarantee prompts and outputs are not used for model training',
					},
					{
						displayName: 'Provider Headquarters',
						name: 'headquarters',
						type: 'string',
						default: '',
						placeholder: 'US, GB, DE  or  !CN',
						description: 'Comma-separated ISO 3166-1 alpha-2 country codes to include (or prefix all with ! to exclude)',
					},
					{
						displayName: 'Required Model Capabilities (has)',
						name: 'requiredCapabilities',
						type: 'multiOptions',
						default: [],
						description: 'Restrict routing to provider endpoints advertising all selected capabilities',
						options: [
							{ name: 'Implicit Caching', value: 'implicit-caching' },
							{ name: 'Reasoning', value: 'reasoning' },
							{ name: 'Structured Output', value: 'structured-output' },
							{ name: 'Tool Use', value: 'tool-use' },
							{ name: 'Vision', value: 'vision' },
							{ name: 'Free Inference', value: 'free' },
						],
					},
					// Session & Observability
					{
						displayName: 'Session ID (Cache Affinity)',
						name: 'sessionId',
						type: 'string',
						default: '',
						placeholder: 'session_123',
						description: 'Stable ID to pin multi-turn conversations to the provider holding the prompt cache',
					},
					{
						displayName: 'Session Affinity',
						name: 'sessionAffinity',
						type: 'boolean',
						default: true,
						description: 'Whether to keep related requests on the same provider holding the prompt cache',
					},
					{
						displayName: 'End-User ID',
						name: 'user',
						type: 'string',
						default: '',
						placeholder: 'user_12345',
						description: 'End-user identifier for Vercel AI Gateway usage and spend attribution',
					},
					{
						displayName: 'Observability Tags',
						name: 'tags',
						type: 'string',
						default: '',
						placeholder: 'team:support, env:production',
						description: 'Comma-separated tags for filtering logs and spend reports in Vercel AI Gateway',
					},
					{
						displayName: 'Safety Identifier',
						name: 'safetyIdentifier',
						type: 'string',
						default: '',
						placeholder: 'usr_hash_abc',
						description: 'Opaque abuse-tracking identifier (max 64 chars) forwarded safely without PII',
					},
					{
						displayName: 'Provider Timeouts (BYOK JSON)',
						name: 'providerTimeoutsJson',
						type: 'string',
						default: '',
						placeholder: '{"openai": 15000, "anthropic": 20000}',
						description: 'JSON map of per-provider timeouts in milliseconds for fast BYOK failover',
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchModels(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				let operation = 'message';
				try {
					const curr = this.getCurrentNodeParameter('operation') as string | undefined;
					if (curr) {
						operation = curr;
					} else {
						operation = (this.getNodeParameter('operation', 0) as string) || 'message';
					}
				} catch {
					try {
						operation = (this.getNodeParameter('operation', 0) as string) || 'message';
					} catch {}
				}

				return searchVercelModels(this, {
					modelType: 'language',
					multimodalOnly: operation === 'analyze',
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

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = (await this.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);
		const operation = this.getNodeParameter('operation', 0) as string;

		const baseHeaders: Record<string, string> = {
			Authorization: `Bearer ${credentials.apiKey}`,
		};

		for (let i = 0; i < items.length; i++) {
			try {
				if (operation === 'getCredits') {
					const response = await this.helpers.request({
						method: 'GET',
						url: `${baseUrl}/credits`,
						headers: baseHeaders,
						json: true,
					});
					returnData.push({ json: response, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'getGeneration') {
					const generationId = (this.getNodeParameter('generationId', i) as string).trim();
					if (!generationId) {
						throw new NodeOperationError(this.getNode(), "Parameter 'generationId' is required", {
							itemIndex: i,
						});
					}
					const response = await this.helpers.request({
						method: 'GET',
						url: `${baseUrl}/generation?id=${encodeURIComponent(generationId)}`,
						headers: baseHeaders,
						json: true,
					});
					returnData.push({ json: response, pairedItem: { item: i } });
					continue;
				}

				const model = extractModelId(this.getNodeParameter('model', i));
				const options = (this.getNodeParameter('options', i, {}) as Record<string, any>) || {};
				const cacheConfig: CacheControlConfig = {
					strategy: (options.cachingStrategy as CachingStrategy) || 'auto',
					ttl: (options.cacheTtl as '5m' | '1h') || '5m',
				};
				const compiled = buildVercelGatewayPayload(options, cacheConfig, credentials.defaultSessionId);

				const messages: any[] = [];
				const systemPrompt = this.getNodeParameter('systemPrompt', i, '') as string;
				if (typeof systemPrompt === 'string' && systemPrompt.trim().length > 0) {
					messages.push({ role: 'system', content: systemPrompt });
				}

				if (operation === 'message') {
					const prompt = this.getNodeParameter('prompt', i) as string;
					messages.push({ role: 'user', content: typeof prompt === 'string' ? prompt : '' });
				} else if (operation === 'analyze') {
					const prompt = this.getNodeParameter('prompt', i) as string;
					const mediaSource = this.getNodeParameter('mediaSource', i, 'binary') as string;
					const contentType = this.getNodeParameter('contentType', i, 'auto') as
						| 'auto'
						| 'file'
						| 'image'
						| 'audio'
						| 'video';
					const content: any[] = [{ type: 'text', text: typeof prompt === 'string' ? prompt : '' }];

					if (mediaSource === 'binary' || mediaSource === 'both') {
						const allBinaries = this.getNodeParameter('allBinaries', i, false) as boolean;
						const itemBinary = items[i].binary;

						if (allBinaries) {
							if (itemBinary) {
								for (const key of Object.keys(itemBinary)) {
									const binaryData = itemBinary[key];
									const binaryDataBuffer = await this.helpers.getBinaryDataBuffer(i, key);
									content.push(
										buildVercelMediaContent(binaryData, binaryDataBuffer, binaryData.fileName || key, contentType),
									);
								}
							}
						} else {
							const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
							const keys = binaryPropertyName
								.split(',')
								.map((k) => k.trim())
								.filter(Boolean);
							for (const key of keys) {
								const binaryData = this.helpers.assertBinaryData(i, key);
								const binaryDataBuffer = await this.helpers.getBinaryDataBuffer(i, key);
								content.push(
									buildVercelMediaContent(binaryData, binaryDataBuffer, binaryData.fileName || key, contentType),
								);
							}
						}
					}

					if (mediaSource === 'urls' || mediaSource === 'both') {
						const rawMediaUrls = this.getNodeParameter('imageUrls', i, '') as any;
						const urls = extractMediaUrls(rawMediaUrls);
						const urlDelivery = this.getNodeParameter('urlDelivery', i, 'direct') as string;

						for (const url of urls) {
							const downloadUrlWithMeta = async (targetUrl: string) => {
								const rawResponse: any = await this.helpers.request({
									method: 'GET',
									url: targetUrl,
									encoding: null,
									json: false,
									resolveWithFullResponse: true,
								});
								const isFull =
									rawResponse &&
									typeof rawResponse === 'object' &&
									!Buffer.isBuffer(rawResponse) &&
									'body' in rawResponse;
								const bodyData = isFull ? rawResponse.body : rawResponse;
								const respHeaders = isFull && rawResponse.headers ? rawResponse.headers : {};
								const headerMime = String(respHeaders['content-type'] || respHeaders['Content-Type'] || '')
									.split(';')[0]
									.trim()
									.toLowerCase();
								const buffer = Buffer.isBuffer(bodyData)
									? bodyData
									: Buffer.from(bodyData as string, 'binary');
								const urlPath = targetUrl.split('?')[0];
								const urlFilename = urlPath.split('/').pop() || '';
								const urlExt = urlFilename.includes('.') ? urlFilename.split('.').pop()?.toLowerCase() || '' : '';
								return { buffer, headerMime, urlFilename, urlExt };
							};

							if (urlDelivery === 'download') {
								try {
									const { buffer, headerMime, urlFilename, urlExt } = await downloadUrlWithMeta(url);
									const respMime =
										headerMime && headerMime !== 'application/octet-stream'
											? headerMime
											: resolveFileMime('', urlExt);

									content.push(
										buildVercelMediaContent(
											{ mimeType: respMime, fileExtension: urlExt, fileName: urlFilename || undefined },
											buffer,
											urlFilename || undefined,
											contentType,
										),
									);
								} catch (err: any) {
									throw new NodeOperationError(
										this.getNode(),
										`Failed to download media from URL "${url}": ${err.message}`,
										{ itemIndex: i },
									);
								}
							} else {
								let targetType = contentType;
								if (targetType === 'auto') {
									const lowerUrl = url.split('?')[0].toLowerCase();
									if (/\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|amr)$/i.test(lowerUrl)) {
										targetType = 'audio';
									} else if (/\.(mp4|m4v|webm|mov|avi|mkv|3gp)$/i.test(lowerUrl)) {
										targetType = 'video';
									} else if (/\.(pdf|txt|csv|doc|docx|xls|xlsx|ppt|pptx|md|json|xml)$/i.test(lowerUrl)) {
										targetType = 'file';
									} else {
										targetType = 'image';
									}
								}

								if (targetType === 'audio') {
									try {
										const { buffer, headerMime, urlFilename, urlExt } = await downloadUrlWithMeta(url);
										const audioMime = resolveAudioMime(headerMime, urlExt);
										content.push(
											buildVercelMediaContent(
												{ mimeType: audioMime, fileExtension: urlExt, fileName: urlFilename || undefined },
												buffer,
												urlFilename || undefined,
												'audio',
											),
										);
									} catch (err: any) {
										throw new NodeOperationError(
											this.getNode(),
											`Failed to download audio from URL "${url}": ${err.message}`,
											{ itemIndex: i },
										);
									}
								} else if (targetType === 'video') {
									try {
										const { buffer, headerMime, urlFilename, urlExt } = await downloadUrlWithMeta(url);
										const videoMime = resolveVideoMime(headerMime, urlExt);
										content.push(
											buildVercelMediaContent(
												{ mimeType: videoMime, fileExtension: urlExt, fileName: urlFilename || undefined },
												buffer,
												urlFilename || undefined,
												'video',
											),
										);
									} catch (err: any) {
										throw new NodeOperationError(
											this.getNode(),
											`Failed to download video from URL "${url}": ${err.message}`,
											{ itemIndex: i },
										);
									}
								} else if (targetType === 'file') {
									try {
										const { buffer, headerMime, urlFilename, urlExt } = await downloadUrlWithMeta(url);
										const fileMime = resolveFileMime(headerMime, urlExt);
										content.push(
											buildVercelMediaContent(
												{ mimeType: fileMime, fileExtension: urlExt, fileName: urlFilename || undefined },
												buffer,
												urlFilename || undefined,
												'file',
											),
										);
									} catch (err: any) {
										throw new NodeOperationError(
											this.getNode(),
											`Failed to download file from URL "${url}": ${err.message}`,
											{ itemIndex: i },
										);
									}
								} else {
									content.push({ type: 'image_url', image_url: { url } });
								}
							}
						}
					}

					messages.push({ role: 'user', content });
				}

				normalizeMessagesForVercelGateway(messages);
				applyCacheControlToMessages(messages, cacheConfig);

				const body: Record<string, any> = {
					model,
					messages,
					...compiled.topLevel,
				};

				if (options.temperature !== undefined) body.temperature = options.temperature;
				if (options.maxTokens !== undefined) body.max_tokens = options.maxTokens;
				if (options.topP !== undefined) body.top_p = options.topP;
				if (options.responseFormat && options.responseFormat !== 'text') {
					body.response_format = { type: options.responseFormat };
				}
				if (Object.keys(compiled.gateway).length > 0) {
					body.providerOptions = { gateway: compiled.gateway };
				}

				const response = await this.helpers.request({
					method: 'POST',
					url: `${baseUrl}/chat/completions`,
					headers: {
						...baseHeaders,
						'Content-Type': 'application/json',
						...compiled.headers,
					},
					body,
					json: true,
				});

				returnData.push({
					json: response,
					pairedItem: { item: i },
				});
			} catch (error: any) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: error.message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
