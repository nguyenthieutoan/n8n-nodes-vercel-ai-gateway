import type { ILoadOptionsFunctions, INodeListSearchResult, INodePropertyOptions } from 'n8n-workflow';
import * as path from 'path';

export const DEFAULT_VERCEL_GATEWAY_BASE_URL = 'https://ai-gateway.vercel.sh/v1';

export interface VercelCredentials {
	apiKey: string;
	baseUrl?: string;
	defaultSessionId?: string;
}

export type CachingStrategy = 'auto' | 'manual_system' | 'manual_system_and_user' | 'auto_and_manual' | 'off';

export interface CacheControlConfig {
	strategy: CachingStrategy;
	ttl: '5m' | '1h';
}

export interface VercelGatewayOptionsInput {
	providerEndpoint?: string;
	providerPinningMode?: 'prefer_order' | 'strict_only';
	customProviderOrder?: string;
	customProvidersOnly?: string;
	providerSort?: 'default' | 'cost' | 'ttft' | 'tps';
	fallbackModels?: string;
	zeroDataRetention?: boolean;
	disallowPromptTraining?: boolean;
	headquarters?: string;
	requiredCapabilities?: string[];
	sessionId?: string;
	sessionAffinity?: boolean;
	user?: string;
	tags?: string;
	safetyIdentifier?: string;
	reasoningEffort?: string;
	providerTimeoutsJson?: string;
	byokJson?: string;
}

export interface CompiledGatewayPayload {
	gateway: Record<string, unknown>;
	topLevel: Record<string, unknown>;
	headers: Record<string, string>;
}

interface ContentBlock {
	type: string;
	text?: string;
	cache_control?: { type: string; ttl?: string };
	[key: string]: unknown;
}

interface ChatMessage {
	role: string;
	content: string | ContentBlock[];
	[key: string]: unknown;
}

export interface ChatRequestBody {
	model?: string;
	messages?: ChatMessage[];
	providerOptions?: {
		gateway?: Record<string, unknown>;
		[key: string]: unknown;
	};
	[key: string]: unknown;
}

interface OpenAIToolCall {
	function?: { arguments?: unknown };
}

interface OpenAIChoice {
	message?: { tool_calls?: OpenAIToolCall[] };
}

export function normalizeBaseUrl(baseUrl?: string): string {
	const raw = (baseUrl || DEFAULT_VERCEL_GATEWAY_BASE_URL).trim();
	return raw.replace(/\/+$/, '') || DEFAULT_VERCEL_GATEWAY_BASE_URL;
}

export function getRootGatewayUrl(baseUrl?: string): string {
	const normalized = normalizeBaseUrl(baseUrl);
	return normalized.endsWith('/v1') ? normalized.slice(0, -3) : normalized;
}

export function parseCsvList(input: unknown): string[] {
	if (Array.isArray(input)) {
		return input.map((s) => String(s).trim()).filter(Boolean);
	}
	if (typeof input === 'string') {
		return input
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
	}
	return [];
}

function tryParseJsonObject(raw: string | undefined): Record<string, unknown> | undefined {
	if (!raw || !raw.trim()) return undefined;
	const parsed = JSON.parse(raw.trim());
	if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
		return parsed as Record<string, unknown>;
	}
	return undefined;
}

export function buildVercelGatewayPayload(
	options: VercelGatewayOptionsInput,
	cacheConfig?: CacheControlConfig,
	fallbackSessionId?: string,
): CompiledGatewayPayload {
	const gateway: Record<string, unknown> = {};
	const topLevel: Record<string, unknown> = {};
	const headers: Record<string, string> = {};

	const orderList = parseCsvList(options.customProviderOrder);
	const onlyList = parseCsvList(options.customProvidersOnly);

	if (options.providerEndpoint && options.providerEndpoint.trim()) {
		const ep = options.providerEndpoint.trim();
		if (options.providerPinningMode === 'prefer_order') {
			if (!orderList.includes(ep)) {
				orderList.unshift(ep);
			}
		} else {
			if (!onlyList.includes(ep)) {
				onlyList.push(ep);
			}
		}
	}

	if (orderList.length > 0) gateway.order = orderList;
	if (onlyList.length > 0) gateway.only = onlyList;

	if (options.providerSort && options.providerSort !== 'default') {
		gateway.sort = options.providerSort;
	}

	const models = parseCsvList(options.fallbackModels);
	if (models.length > 0) {
		gateway.models = models;
	}

	if (options.zeroDataRetention === true) {
		gateway.zeroDataRetention = true;
	}

	if (options.disallowPromptTraining === true) {
		gateway.disallowPromptTraining = true;
	}

	const headquarters = parseCsvList(options.headquarters);
	if (headquarters.length > 0) {
		gateway.headquarters = headquarters;
	}

	if (Array.isArray(options.requiredCapabilities) && options.requiredCapabilities.length > 0) {
		const cleanCaps = options.requiredCapabilities.map((c) => c.trim()).filter(Boolean);
		if (cleanCaps.length > 0) gateway.has = cleanCaps;
	}

	const effectiveSessionId = (options.sessionId || fallbackSessionId || '').trim();
	if (effectiveSessionId) {
		gateway.sessionId = effectiveSessionId;
		headers['x-session-id'] = effectiveSessionId;
	}

	if (options.sessionAffinity === false) {
		gateway.sessionAffinity = false;
	}

	if (options.user && options.user.trim()) {
		gateway.user = options.user.trim();
	}

	const tags = parseCsvList(options.tags);
	if (tags.length > 0) {
		gateway.tags = tags;
	}

	if (options.safetyIdentifier && options.safetyIdentifier.trim()) {
		const sid = options.safetyIdentifier.trim().slice(0, 64);
		gateway.safetyIdentifier = sid;
		topLevel.safety_identifier = sid;
	}

	if (options.reasoningEffort && options.reasoningEffort !== 'default') {
		topLevel.reasoning_effort = options.reasoningEffort;
	}

	if (options.providerTimeoutsJson && options.providerTimeoutsJson.trim()) {
		const parsed = tryParseJsonObject(options.providerTimeoutsJson);
		if (parsed) {
			gateway.providerTimeouts = 'byok' in parsed ? parsed : { byok: parsed };
		}
	}

	if (options.byokJson && options.byokJson.trim()) {
		const parsed = tryParseJsonObject(options.byokJson);
		if (parsed) {
			gateway.byok = parsed;
		}
	}

	if (cacheConfig && (cacheConfig.strategy === 'auto' || cacheConfig.strategy === 'auto_and_manual')) {
		gateway.caching = 'auto';
		topLevel.caching = 'auto';
	}

	return { gateway, topLevel, headers };
}

export function applyCacheControlToMessages(
	messages: ChatMessage[],
	cacheConfig: CacheControlConfig,
): ChatMessage[] {
	if (
		cacheConfig.strategy !== 'manual_system' &&
		cacheConfig.strategy !== 'manual_system_and_user' &&
		cacheConfig.strategy !== 'auto_and_manual'
	) {
		return messages;
	}

	const cacheMarker: { type: 'ephemeral'; ttl?: string } = { type: 'ephemeral' };
	if (cacheConfig.ttl === '1h') {
		cacheMarker.ttl = '1h';
	}

	const applyMarkerToMessage = (msg: ChatMessage, marker: { type: 'ephemeral'; ttl?: string }) => {
		if (typeof msg.content === 'string') {
			msg.content = [
				{
					type: 'text',
					text: msg.content,
					cache_control: marker,
				},
			];
		} else if (Array.isArray(msg.content) && msg.content.length > 0) {
			const lastBlock = msg.content[msg.content.length - 1];
			if (lastBlock && typeof lastBlock === 'object') {
				lastBlock.cache_control = marker;
			}
		}
	};

	for (const msg of messages) {
		if (msg.role === 'system') {
			applyMarkerToMessage(msg, { ...cacheMarker });
		}
	}

	if (cacheConfig.strategy === 'manual_system_and_user') {
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role === 'user') {
				applyMarkerToMessage(msg, { type: 'ephemeral' });
				break;
			}
		}
	}

	return messages;
}

export function injectGatewayOptionsIntoBody(
	body: ChatRequestBody,
	compiled: CompiledGatewayPayload,
	cacheConfig?: CacheControlConfig,
): ChatRequestBody {
	if (cacheConfig && Array.isArray(body.messages)) {
		applyCacheControlToMessages(body.messages, cacheConfig);
	}

	for (const [k, v] of Object.entries(compiled.topLevel)) {
		body[k] = v;
	}

	if (Object.keys(compiled.gateway).length > 0) {
		const existingProviderOpts =
			typeof body.providerOptions === 'object' && body.providerOptions !== null ? body.providerOptions : {};
		const existingGateway =
			typeof existingProviderOpts.gateway === 'object' && existingProviderOpts.gateway !== null
				? (existingProviderOpts.gateway as Record<string, unknown>)
				: {};

		body.providerOptions = {
			...existingProviderOpts,
			gateway: {
				...existingGateway,
				...compiled.gateway,
			},
		};
	}

	return body;
}

function isOpenAIResponseWithChoices(json: unknown): json is { choices: OpenAIChoice[] } {
	return (
		typeof json === 'object' &&
		json !== null &&
		'choices' in json &&
		Array.isArray((json as { choices: unknown }).choices)
	);
}

export function fixEmptyToolCallArguments(json: unknown): boolean {
	if (!isOpenAIResponseWithChoices(json)) return false;

	const isInvalidArgs = (args: unknown): boolean => typeof args !== 'string' || !args.trim();

	const toolCallsToFix = json.choices
		.flatMap((choice) => choice.message?.tool_calls ?? [])
		.filter((tc) => tc.function && isInvalidArgs(tc.function.arguments));

	if (toolCallsToFix.length === 0) return false;

	for (const tc of toolCallsToFix) {
		if (!tc.function) continue;
		const { arguments: args } = tc.function;
		const isPlainObject = typeof args === 'object' && args !== null && !Array.isArray(args);
		tc.function.arguments = isPlainObject ? JSON.stringify(args) : '{}';
	}

	return true;
}

export function createVercelGatewayFetch(
	baseFetch: typeof globalThis.fetch,
	compiled: CompiledGatewayPayload,
	cacheConfig?: CacheControlConfig,
): typeof globalThis.fetch {
	return async (input, init) => {
		let modifiedInit = init;

		const mergedHeaders = new Headers(init?.headers);
		for (const [hk, hv] of Object.entries(compiled.headers)) {
			if (!mergedHeaders.has(hk)) {
				mergedHeaders.set(hk, hv);
			}
		}

		if (init?.body && typeof init.body === 'string') {
			try {
				let body = JSON.parse(init.body) as ChatRequestBody;
				body = injectGatewayOptionsIntoBody(body, compiled, cacheConfig);
				modifiedInit = {
					...init,
					headers: mergedHeaders,
					body: JSON.stringify(body),
				};
			} catch {
				modifiedInit = { ...init, headers: mergedHeaders };
			}
		} else if (Object.keys(compiled.headers).length > 0) {
			modifiedInit = { ...init, headers: mergedHeaders };
		}

		const response = await baseFetch(input, modifiedInit);

		const contentType = response.headers.get('content-type') ?? '';
		if (!contentType.includes('json')) return response;

		const clone = response.clone();
		let json: unknown;
		try {
			json = await response.json();
		} catch {
			return clone;
		}

		if (!fixEmptyToolCallArguments(json)) return clone;

		const fixedBody = JSON.stringify(json);
		return new Response(fixedBody, {
			status: response.status,
			statusText: response.statusText,
			headers: { 'content-type': contentType },
		});
	};
}

export function extractMediaUrls(input: unknown): string[] {
	if (!input) return [];

	if (Array.isArray(input)) {
		return input
			.map((item) => extractMediaUrls(item))
			.reduce((acc: string[], val: string[]) => acc.concat(val), [])
			.filter(Boolean);
	}

	const rawStr = typeof input === 'string' ? input : String(input);
	const trimmed = rawStr.trim();
	if (!trimmed) return [];

	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		try {
			const parsed = JSON.parse(trimmed);
			if (Array.isArray(parsed)) {
				return extractMediaUrls(parsed);
			}
		} catch {
			// Fallback to text extraction
		}
	}

	if (trimmed.startsWith('data:')) {
		return [trimmed];
	}

	if (/[\r\n]/.test(trimmed)) {
		return trimmed
			.split(/[\r\n]+/)
			.map((line: string) => line.trim().replace(/^['"\[\]]+|['"\[\],]+$/g, '').trim())
			.filter((u: string) => u.length > 0);
	}

	if (/^https?:\/\/\S+$/i.test(trimmed)) {
		const clean = trimmed.replace(/^['"\[\]]+|['"\[\]]+$/g, '').trim();
		return clean ? [clean] : [];
	}

	const urlRegex = /(https?:\/\/[^\s,"'<>\[\]]+|data:[^\s"'<>\[\]]+)/gi;
	const matches = trimmed.match(urlRegex);
	if (matches && matches.length > 0) {
		return matches;
	}

	const cleaned = trimmed.replace(/[\[\]"'`]/g, ' ');
	return cleaned
		.split(/[\r\n,]+/)
		.map((u: string) => u.trim())
		.filter((u: string) => u.length > 0);
}

export function resolveFileMime(mimeType: string, ext: string): string {
	if (mimeType && mimeType !== 'application/octet-stream') {
		return mimeType;
	}
	switch (ext) {
		case 'pdf':
			return 'application/pdf';
		case 'txt':
		case 'log':
			return 'text/plain';
		case 'csv':
			return 'text/csv';
		case 'md':
		case 'markdown':
			return 'text/markdown';
		case 'json':
			return 'application/json';
		case 'xml':
			return 'application/xml';
		case 'yaml':
		case 'yml':
			return 'text/yaml';
		case 'docx':
			return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
		case 'xlsx':
			return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
		case 'pptx':
			return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
		case 'doc':
			return 'application/msword';
		case 'xls':
			return 'application/vnd.ms-excel';
		case 'ppt':
			return 'application/vnd.ms-powerpoint';
		default:
			return mimeType || 'application/octet-stream';
	}
}

export function resolveAudioFormat(mimeType: string, ext: string): string {
	const supportedFormats = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba', 'opus', 'pcm'];
	if (supportedFormats.includes(ext)) {
		return ext;
	}
	if (mimeType.includes('wav')) return 'wav';
	if (mimeType.includes('ogg')) return 'ogg';
	if (mimeType.includes('m4a') || mimeType.includes('mp4')) return 'm4a';
	if (mimeType.includes('aac')) return 'aac';
	if (mimeType.includes('flac')) return 'flac';
	if (mimeType.includes('webm')) return 'weba';
	if (mimeType.includes('opus')) return 'opus';
	return 'mp3';
}

/**
 * Formats binary data into the exact Vercel AI Gateway Chat Completions multimodal schema.
 * Note: For PDF / documents, Vercel Chat Completions expects
 * `{ type: 'file', file: { data: base64, media_type: mime, filename } }`.
 */
export function buildVercelMediaContent(
	binaryData: { mimeType?: string; fileExtension?: string; fileName?: string } | undefined,
	binaryDataBuffer: Buffer,
	fileName?: string,
	contentType: 'auto' | 'file' | 'image' | 'audio' | 'video' = 'auto',
): Record<string, unknown> {
	const mimeType = (binaryData?.mimeType || '').toLowerCase();
	const ext =
		(binaryData?.fileExtension || '').toLowerCase() ||
		(fileName ? fileName.split('.').pop()?.toLowerCase() : '') ||
		'';
	const base64Data = binaryDataBuffer.toString('base64');
	const filename = fileName || binaryData?.fileName || 'document';

	let targetType = contentType;
	if (targetType === 'auto') {
		if (
			mimeType.startsWith('audio/') ||
			['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'weba', 'opus', 'pcm'].includes(ext)
		) {
			targetType = 'audio';
		} else if (
			mimeType.startsWith('video/') ||
			['mp4', 'webm', 'mov', 'avi', 'mkv', 'flv', 'wmv'].includes(ext)
		) {
			targetType = 'video';
		} else if (
			mimeType.startsWith('image/') ||
			['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'tiff'].includes(ext)
		) {
			targetType = 'image';
		} else {
			targetType = 'file';
		}
	}

	if (targetType === 'audio') {
		return {
			type: 'input_audio',
			input_audio: {
				data: base64Data,
				format: resolveAudioFormat(mimeType, ext),
			},
		};
	}

	if (targetType === 'video') {
		const videoMime = mimeType.startsWith('video/') ? mimeType : ext ? `video/${ext}` : 'video/mp4';
		return {
			type: 'video_url',
			video_url: {
				url: `data:${videoMime};base64,${base64Data}`,
			},
		};
	}

	if (targetType === 'image') {
		const imageMime = mimeType.startsWith('image/')
			? mimeType
			: ext
				? `image/${ext === 'jpg' ? 'jpeg' : ext}`
				: 'image/jpeg';
		return {
			type: 'image_url',
			image_url: {
				url: `data:${imageMime};base64,${base64Data}`,
			},
		};
	}

	const fileMime = resolveFileMime(mimeType, ext);
	return {
		type: 'file',
		file: {
			data: base64Data,
			media_type: fileMime,
			filename,
		},
	};
}

export async function searchVercelModels(
	context: ILoadOptionsFunctions,
	options: {
		modelType?: string;
		multimodalOnly?: boolean;
		filter?: string;
		fallbackModels?: Array<{ id: string; name: string; description?: string }>;
	} = {},
): Promise<INodeListSearchResult> {
	let credentials: VercelCredentials | undefined;
	try {
		credentials = (await context.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
	} catch {
		// Allow public model catalog lookup even before credentials are saved
	}

	const baseUrl = normalizeBaseUrl(credentials?.baseUrl);
	const headers: Record<string, string> = {};
	if (credentials?.apiKey) {
		headers.Authorization = `Bearer ${credentials.apiKey}`;
	}

	let models: any[] = [];
	try {
		const response = await context.helpers.request({
			method: 'GET',
			url: `${baseUrl}/models`,
			headers,
			json: true,
		});
		if (response && Array.isArray(response.data)) {
			models = response.data;
		}
	} catch {
		models = options.fallbackModels || [];
	}

	if (models.length === 0 && options.fallbackModels) {
		models = options.fallbackModels;
	}

	if (options.modelType) {
		models = models.filter((m) => !m.type || m.type === options.modelType);
	}

	if (options.multimodalOnly) {
		models = models.filter((m) => {
			const inputs: string[] = m.modalities?.input || [];
			const tags: string[] = m.tags || [];
			return (
				inputs.includes('image') ||
				inputs.includes('pdf') ||
				inputs.includes('file') ||
				inputs.includes('audio') ||
				inputs.includes('video') ||
				tags.includes('vision') ||
				tags.includes('file-input')
			);
		});
	}

	let results = models.map((m) => {
		const id = String(m.id || '');
		const title = m.name && m.name !== id ? `${m.name} (${id})` : id;

		const badges: string[] = [];
		if (m.pricing?.input && m.pricing?.output) {
			const inM = (parseFloat(m.pricing.input) * 1_000_000).toFixed(2);
			const outM = (parseFloat(m.pricing.output) * 1_000_000).toFixed(2);
			badges.push(`$${inM}/$${outM}/1M`);
		} else if (m.pricing?.input) {
			const inM = (parseFloat(m.pricing.input) * 1_000_000).toFixed(2);
			badges.push(`$${inM}/1M`);
		}
		if (m.zdr && m.zdr !== 'none') badges.push(`ZDR:${m.zdr}`);
		if (m.context_window) badges.push(`${Math.round(m.context_window / 1000)}k ctx`);

		let desc = m.description || '';
		if (badges.length > 0) {
			desc = desc ? `[${badges.join(' | ')}] ${desc}` : `[${badges.join(' | ')}]`;
		}
		if (desc.length > 150) {
			desc = desc.slice(0, 147) + '...';
		}

		return {
			name: title,
			value: id,
			description: desc || undefined,
		};
	});

	results.sort((a, b) => a.value.localeCompare(b.value));

	if (options.filter) {
		const f = options.filter.toLowerCase();
		results = results.filter(
			(r) =>
				r.name.toLowerCase().includes(f) ||
				r.value.toLowerCase().includes(f) ||
				(r.description && r.description.toLowerCase().includes(f)),
		);
	}

	return { results };
}

export async function loadVercelModelEndpoints(
	context: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	let credentials: VercelCredentials | undefined;
	try {
		credentials = (await context.getCredentials('vercelAiGatewayCommunityApi')) as VercelCredentials;
	} catch {}

	let model = '';
	try {
		const raw = context.getNodeParameter('model', 0) as any;
		model = typeof raw === 'object' && raw !== null && 'value' in raw ? String(raw.value || '') : String(raw || '');
	} catch {
		try {
			const raw = context.getCurrentNodeParameter('model') as any;
			model = typeof raw === 'object' && raw !== null && 'value' in raw ? String(raw.value || '') : String(raw || '');
		} catch {}
	}
	model = model.trim();

	if (!model || !model.includes('/')) {
		return [
			{
				name: 'Default / Auto (Vercel Gateway smart routing)',
				value: '',
				description: 'Select a provider/model above to inspect individual inference providers',
			},
		];
	}

	const baseUrl = normalizeBaseUrl(credentials?.baseUrl);
	const headers: Record<string, string> = {};
	if (credentials?.apiKey) {
		headers.Authorization = `Bearer ${credentials.apiKey}`;
	}

	try {
		const response = await context.helpers.request({
			method: 'GET',
			url: `${baseUrl}/models/${model}/endpoints`,
			headers,
			json: true,
		});

		const endpoints = response?.data?.endpoints || [];
		if (!Array.isArray(endpoints) || endpoints.length === 0) {
			return [
				{
					name: 'Default / Auto (Vercel Gateway smart routing)',
					value: '',
					description: 'Vercel AI Gateway routes automatically based on health and latency',
				},
			];
		}

		const options: INodePropertyOptions[] = [
			{
				name: 'Default / Auto (Vercel Gateway smart routing)',
				value: '',
				description: 'Allow Vercel AI Gateway to select and fail over between healthy providers automatically',
			},
		];

		for (const ep of endpoints) {
			const slug = ep.provider_name || '';
			if (!slug) continue;

			const promptPerM = ep.pricing?.prompt
				? (parseFloat(ep.pricing.prompt) * 1_000_000).toFixed(2)
				: '';
			const compPerM = ep.pricing?.completion
				? (parseFloat(ep.pricing.completion) * 1_000_000).toFixed(2)
				: '';
			const pricingStr = promptPerM && compPerM ? ` ($${promptPerM}/$${compPerM} per 1M)` : '';

			const cacheRead = ep.pricing?.input_cache_read
				? `$${(parseFloat(ep.pricing.input_cache_read) * 1_000_000).toFixed(2)} read`
				: '';
			const cacheWrite = ep.pricing?.input_cache_write
				? `$${(parseFloat(ep.pricing.input_cache_write) * 1_000_000).toFixed(2)} write`
				: '';
			const cacheStr = cacheRead || cacheWrite ? ` | Cache: ${[cacheRead, cacheWrite].filter(Boolean).join('/')}` : '';

			const flags: string[] = [];
			if (ep.has_zdr) flags.push('ZDR');
			if (ep.has_no_training) flags.push('No-Train');
			if (ep.supports_implicit_caching) flags.push('Implicit-Cache');
			else if (Array.isArray(ep.tags) && ep.tags.includes('explicit-caching')) flags.push('Explicit-Cache');
			const flagsStr = flags.length > 0 ? ` [${flags.join(', ')}]` : '';

			const latency = ep.latency_last_1h?.p50 ? ` | TTFT: ${Math.round(ep.latency_last_1h.p50)}ms` : '';
			const throughput = ep.throughput_last_1h?.p50 ? ` | ${Math.round(ep.throughput_last_1h.p50)} tok/s` : '';
			const uptime =
				ep.uptime_last_1d !== null && ep.uptime_last_1d !== undefined
					? ` | 24h Up: ${Number(ep.uptime_last_1d).toFixed(1)}%`
					: '';

			options.push({
				name: `${slug}${pricingStr}${flagsStr}`,
				value: slug,
				description: `Provider slug: ${slug}${cacheStr}${latency}${throughput}${uptime}`,
			});
		}

		return options;
	} catch {
		return [
			{
				name: 'Default / Auto (Vercel Gateway smart routing)',
				value: '',
				description: 'Vercel AI Gateway will route requests automatically',
			},
		];
	}
}

export function extractModelId(rawModel: unknown): string {
	if (rawModel && typeof rawModel === 'object' && 'value' in rawModel) {
		return String((rawModel as { value?: unknown }).value || '').trim();
	}
	return String(rawModel || '').trim();
}

export function requireN8nDependency(dependencyName: string): any {
	try {
		return require(dependencyName);
	} catch {}

	const tryRequire = (targetPath: string) => {
		try {
			return require(targetPath);
		} catch {
			return null;
		}
	};

	const candidateDirs: string[] = [];
	let currentDir = __dirname;
	while (currentDir) {
		candidateDirs.push(currentDir);
		const parent = path.dirname(currentDir);
		if (parent === currentDir) break;
		currentDir = parent;
	}

	try {
		if (process.cwd()) {
			let cwdDir = process.cwd();
			while (cwdDir) {
				candidateDirs.push(cwdDir);
				const parent = path.dirname(cwdDir);
				if (parent === cwdDir) break;
				cwdDir = parent;
			}
		}
	} catch {}

	if (require.main && require.main.filename) {
		try {
			let mainDir = path.dirname(require.main.filename);
			while (mainDir) {
				candidateDirs.push(mainDir);
				const parent = path.dirname(mainDir);
				if (parent === mainDir) break;
				mainDir = parent;
			}
		} catch {}
	}

	for (const gp of [
		'/home/node',
		'/data',
		'/usr/local/lib/node_modules/n8n',
		'/usr/local/lib/node_modules',
		'/usr/lib/node_modules',
		'/opt/n8n',
	]) {
		candidateDirs.push(gp);
	}

	for (const pkg of ['@n8n/n8n-nodes-langchain', 'n8n-nodes-base', 'n8n-workflow', 'n8n']) {
		try {
			const pkgPath = require.resolve(pkg);
			let dir = path.dirname(pkgPath);
			while (dir) {
				candidateDirs.push(dir);
				const parent = path.dirname(dir);
				if (parent === dir) break;
				dir = parent;
			}
		} catch {}
	}

	const uniqueDirs = [...new Set(candidateDirs)];

	for (const sDir of uniqueDirs) {
		try {
			const resolved = require.resolve(dependencyName, { paths: [sDir] });
			const res = tryRequire(resolved);
			if (res) return res;
		} catch {}
	}

	for (const dir of uniqueDirs) {
		const pathsToCheck = [
			path.join(dir, 'node_modules', dependencyName),
			path.join(dir, 'node_modules', '@n8n', 'n8n-nodes-langchain', 'node_modules', dependencyName),
			path.join(dir, dependencyName),
		];
		for (const p of pathsToCheck) {
			const res = tryRequire(p);
			if (res) return res;
		}
	}

	throw new Error(`Could not resolve ${dependencyName} from n8n's runtime`);
}

export function getAiUtilities(): any {
	try {
		const dep = ['@n8n', 'ai-utilities'].join('/');
		return requireN8nDependency(dep);
	} catch {
		return null;
	}
}
