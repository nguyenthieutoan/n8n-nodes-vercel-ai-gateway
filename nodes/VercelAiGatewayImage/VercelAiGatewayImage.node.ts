import {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
	NodeOperationError,
} from 'n8n-workflow';
import {
	buildVercelGatewayPayload,
	extractMediaUrls,
	extractModelId,
	normalizeBaseUrl,
	searchVercelModels,
	type VercelCredentials,
} from '../shared/vercelGatewayHelpers';

const DEFAULT_FALLBACK_IMAGE_MODELS = [
	{ id: 'google/gemini-3.1-flash-image', name: 'Google: Gemini 3.1 Flash Image' },
	{ id: 'openai/gpt-image-2', name: 'OpenAI: GPT Image 2' },
	{ id: 'bfl/flux-2-pro', name: 'Black Forest Labs: FLUX 2 Pro' },
];

export function isImageOnlyModelId(modelId: string): boolean {
	return /(flux|recraft|imagen|gpt-image|dall-e|seedream|grok-imagine|bfl\/|ideogram|mai-image|minimax\/.*image|kling-image|klingai\/.*image|muse-image|topaz\/wonder)/i.test(
		modelId,
	);
}

export class VercelAiGatewayImage implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Vercel AI Gateway Image Generation',
		name: 'vercelAiGatewayImage',
		icon: { light: 'file:vercel.svg', dark: 'file:vercel.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{typeof $parameter["model"] === "object" ? ($parameter["model"].value || "") : $parameter["model"]}}',
		description:
			'Generate and edit images via Vercel AI Gateway (supports both /v1/images/generations and multimodal /v1/chat/completions)',
		defaults: {
			name: 'Vercel AI Gateway Image',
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
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'list', value: 'openai/gpt-image-2' },
				required: true,
				description: 'Choose an image model from the Vercel AI Gateway catalog or enter a custom ID',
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
						placeholder: 'openai/gpt-image-2',
					},
				],
			},
			{
				displayName: 'Prompt',
				name: 'prompt',
				type: 'string',
				typeOptions: { rows: 4 },
				default: '',
				required: true,
				description: 'Text description of the image to generate or edit',
			},
			{
				displayName: 'API Mode',
				name: 'apiMode',
				type: 'options',
				options: [
					{
						name: 'Auto-Detect by Model',
						value: 'auto',
						description: 'Uses /v1/images/generations for image-only models (GPT Image, FLUX, Recraft) and /v1/chat/completions for multimodal LLMs (Gemini Image)',
					},
					{
						name: 'Images API (/v1/images/generations)',
						value: 'imagesApi',
						description: 'Force OpenAI-compatible Images API endpoint',
					},
					{
						name: 'Multimodal Chat API (/v1/chat/completions)',
						value: 'chatApi',
						description: 'Force Chat Completions endpoint with modalities: ["text", "image"]',
					},
				],
				default: 'auto',
				description: 'Which Vercel AI Gateway endpoint to invoke',
			},
			{
				displayName: 'Generation Mode',
				name: 'mode',
				type: 'options',
				options: [
					{ name: 'Text to Image', value: 'textToImage' },
					{ name: 'Image to Image (Reference / Edit)', value: 'imageToImage' },
				],
				default: 'textToImage',
				description: 'Whether to generate from prompt only or include reference image(s)',
			},
			{
				displayName: 'Reference Image Source',
				name: 'referenceSource',
				type: 'options',
				options: [
					{ name: 'Binary Data', value: 'binary' },
					{ name: 'Image URL(s)', value: 'urls' },
					{ name: 'Both (Binary & URLs)', value: 'both' },
				],
				default: 'binary',
				displayOptions: { show: { mode: ['imageToImage'] } },
			},
			{
				displayName: 'Binary Property Name',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: { show: { mode: ['imageToImage'], referenceSource: ['binary', 'both'] } },
			},
			{
				displayName: 'Reference Image URL(s)',
				name: 'referenceUrls',
				type: 'string',
				typeOptions: { rows: 2 },
				default: '',
				displayOptions: { show: { mode: ['imageToImage'], referenceSource: ['urls', 'both'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Size',
						name: 'size',
						type: 'options',
						options: [
							{ name: 'Auto / Model Default', value: 'auto' },
							{ name: '1024x1024 (Square)', value: '1024x1024' },
							{ name: '1536x1024 (Landscape)', value: '1536x1024' },
							{ name: '1024x1536 (Portrait)', value: '1024x1536' },
							{ name: '1792x1024 (Wide)', value: '1792x1024' },
							{ name: '1024x1792 (Tall)', value: '1024x1792' },
						],
						default: 'auto',
						description: 'Image size (applies to Images API)',
					},
					{
						displayName: 'Number of Images (n)',
						name: 'numImages',
						type: 'number',
						typeOptions: { minValue: 1, maxValue: 10 },
						default: 1,
						description: 'Number of images to generate (applies to Images API)',
					},
					{
						displayName: 'Output Binary Property',
						name: 'outputBinaryPropertyName',
						type: 'string',
						default: 'data',
						description: 'Name of the binary property in which to store the generated image',
					},
					{
						displayName: 'Simplify',
						name: 'simplify',
						type: 'boolean',
						default: true,
						description: 'Whether to return a simplified version of the response instead of the raw data',
					},
					{
						displayName: 'Fallback Models',
						name: 'fallbackModels',
						type: 'string',
						default: '',
						placeholder: 'bfl/flux-2-pro, openai/gpt-image-2',
						description: 'Comma- or newline-separated backup image models tried automatically if the primary model fails (must match endpoint type)',
					},
					{
						displayName: 'Zero Data Retention (ZDR)',
						name: 'zeroDataRetention',
						type: 'boolean',
						default: false,
						description: 'Whether to route strictly to ZDR-compliant providers',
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
						description: 'Comma-separated tags for spend and usage tracking',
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
					imageGenerationOnly: true,
					filter,
					fallbackModels: DEFAULT_FALLBACK_IMAGE_MODELS,
				});
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = (await this.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);

		for (let i = 0; i < items.length; i++) {
			try {
				const model = extractModelId(this.getNodeParameter('model', i));
				const prompt = this.getNodeParameter('prompt', i) as string;
				const apiMode = this.getNodeParameter('apiMode', i, 'auto') as string;
				const mode = this.getNodeParameter('mode', i, 'textToImage') as string;
				const options = (this.getNodeParameter('options', i, {}) as Record<string, any>) || {};
				const compiled = buildVercelGatewayPayload(options, undefined, credentials.defaultSessionId);

				const referenceUrls: string[] = [];
				if (mode === 'imageToImage') {
					const refSource = this.getNodeParameter('referenceSource', i, 'binary') as string;
					if (refSource === 'binary' || refSource === 'both') {
						const props = (this.getNodeParameter('binaryPropertyName', i, 'data') as string)
							.split(',')
							.map((p) => p.trim())
							.filter(Boolean);
						for (const prop of props) {
							const binData = this.helpers.assertBinaryData(i, prop);
							const binBuffer = await this.helpers.getBinaryDataBuffer(i, prop);
							referenceUrls.push(`data:${binData.mimeType || 'image/png'};base64,${binBuffer.toString('base64')}`);
						}
					}
					if (refSource === 'urls' || refSource === 'both') {
						const rawUrls = this.getNodeParameter('referenceUrls', i, '');
						referenceUrls.push(...extractMediaUrls(rawUrls));
					}
				}

				if (mode === 'imageToImage' && referenceUrls.length === 0) {
					throw new NodeOperationError(
						this.getNode(),
						'Image-to-Image mode requires at least one reference image (binary property or URL)',
						{ itemIndex: i },
					);
				}

				const useChatApi =
					apiMode === 'chatApi' || (apiMode === 'auto' && !isImageOnlyModelId(model));

				const collectedImages: Array<{ mimeType: string; buffer: Buffer; url?: string }> = [];
				let rawResponse: any;
				let textSummary: string | undefined;

				if (useChatApi) {
					const content: any[] = [{ type: 'text', text: prompt }];
					for (const refUrl of referenceUrls) {
						content.push({ type: 'image_url', image_url: { url: refUrl } });
					}
					const body: Record<string, any> = {
						model,
						messages: [{ role: 'user', content }],
						modalities: ['text', 'image'],
						stream: false,
					};
					if (Object.keys(compiled.gateway).length > 0) {
						body.providerOptions = { gateway: compiled.gateway };
					}

					rawResponse = await this.helpers.request({
						method: 'POST',
						url: `${baseUrl}/chat/completions`,
						headers: {
							Authorization: `Bearer ${credentials.apiKey}`,
							'Content-Type': 'application/json',
							...compiled.headers,
						},
						body,
						json: true,
					});

					const message = rawResponse?.choices?.[0]?.message;
					textSummary = typeof message?.content === 'string' ? message.content : undefined;
					const imagesArr = Array.isArray(message?.images) ? message.images : [];
					for (const img of imagesArr) {
						const imgUrl = img?.image_url?.url || '';
						if (imgUrl.startsWith('data:')) {
							const match = imgUrl.match(/^data:([^;]+);base64,(.+)$/);
							if (match) {
								collectedImages.push({
									mimeType: match[1],
									buffer: Buffer.from(match[2], 'base64'),
								});
							}
						} else if (imgUrl.startsWith('http')) {
							const raw = await this.helpers.request({ method: 'GET', url: imgUrl, encoding: null, json: false });
							collectedImages.push({
								mimeType: 'image/png',
								buffer: Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string, 'binary'),
								url: imgUrl,
							});
						}
					}
				} else {
					const isEdit = mode === 'imageToImage' && referenceUrls.length > 0;
					const body: Record<string, any> = {
						model,
						prompt,
					};
					if (isEdit) {
						body.images = referenceUrls.map((url) => ({ image_url: url }));
					}
					if (options.size && options.size !== 'auto') body.size = options.size;
					if (options.numImages && options.numImages > 1) body.n = options.numImages;
					if (Object.keys(compiled.gateway).length > 0) {
						body.providerOptions = { gateway: compiled.gateway };
					}

					rawResponse = await this.helpers.request({
						method: 'POST',
						url: `${baseUrl}/${isEdit ? 'images/edits' : 'images/generations'}`,
						headers: {
							Authorization: `Bearer ${credentials.apiKey}`,
							'Content-Type': 'application/json',
							...compiled.headers,
						},
						body,
						json: true,
					});

					const dataArr = Array.isArray(rawResponse?.data) ? rawResponse.data : [];
					for (const item of dataArr) {
						if (item.b64_json) {
							collectedImages.push({
								mimeType: item.media_type || 'image/png',
								buffer: Buffer.from(item.b64_json, 'base64'),
							});
						} else if (item.url && item.url.startsWith('http')) {
							const raw = await this.helpers.request({
								method: 'GET',
								url: item.url,
								encoding: null,
								json: false,
							});
							collectedImages.push({
								mimeType: item.media_type || 'image/png',
								buffer: Buffer.isBuffer(raw) ? raw : Buffer.from(raw as string, 'binary'),
								url: item.url,
							});
						}
					}
				}

				if (collectedImages.length === 0) {
					const detail = textSummary ? ` Model reply: ${textSummary.slice(0, 300)}` : '';
					throw new NodeOperationError(
						this.getNode(),
						`Vercel AI Gateway returned no generated images.${detail}`,
						{
							itemIndex: i,
						},
					);
				}

				const outBinaryProperty = options.outputBinaryPropertyName || 'data';
				const simplify = options.simplify !== false;

				for (let idx = 0; idx < collectedImages.length; idx++) {
					const img = collectedImages[idx];
					const ext = img.mimeType.includes('jpeg')
						? 'jpg'
						: img.mimeType.includes('webp')
							? 'webp'
							: 'png';
					const binaryData = await this.helpers.prepareBinaryData(
						img.buffer,
						`vercel_image_${i}_${idx}.${ext}`,
						img.mimeType,
					);

					const jsonPayload = simplify
						? {
								prompt,
								model,
								imageIndex: idx,
								totalImages: collectedImages.length,
								mimeType: img.mimeType,
								...(textSummary ? { text: textSummary } : {}),
								...(rawResponse?.usage ? { usage: rawResponse.usage } : {}),
							}
						: {
								...rawResponse,
								imageIndex: idx,
								...(img.url ? { url: img.url } : {}),
							};

					returnData.push({
						json: jsonPayload,
						binary: {
							[outBinaryProperty]: binaryData,
						},
						pairedItem: { item: i },
					});
				}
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
