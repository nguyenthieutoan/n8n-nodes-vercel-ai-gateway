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
			.split(/[,\r\n]+/)
			.map((s) => s.trim())
			.filter(Boolean);
	}
	return [];
}

function tryParseJsonObject(raw: string | undefined, fieldLabel: string): Record<string, unknown> | undefined {
	if (!raw || !raw.trim()) return undefined;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.trim());
	} catch (err: any) {
		throw new Error(`Invalid JSON in '${fieldLabel}': ${err?.message || 'parse error'}`);
	}
	if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
		return parsed as Record<string, unknown>;
	}
	throw new Error(`'${fieldLabel}' must be a JSON object`);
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
		if (options.providerPinningMode === 'strict_only') {
			if (!onlyList.includes(ep)) {
				onlyList.push(ep);
			}
		} else {
			if (!orderList.includes(ep)) {
				orderList.unshift(ep);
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
		const parsed = tryParseJsonObject(options.providerTimeoutsJson, 'providerTimeoutsJson');
		if (parsed) {
			gateway.providerTimeouts = 'byok' in parsed ? parsed : { byok: parsed };
		}
	}

	if (options.byokJson && options.byokJson.trim()) {
		const parsed = tryParseJsonObject(options.byokJson, 'byokJson');
		if (parsed) {
			gateway.byok = parsed;
		}
	}

	if (cacheConfig && (cacheConfig.strategy === 'auto' || cacheConfig.strategy === 'auto_and_manual')) {
		gateway.caching = 'auto';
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
	if (Array.isArray(body.messages)) {
		normalizeMessagesForVercelGateway(body.messages);
		if (cacheConfig) {
			applyCacheControlToMessages(body.messages, cacheConfig);
		}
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

const AUDIO_MIME_BY_EXT: Record<string, string> = {
	mp3: 'audio/mpeg',
	mpeg: 'audio/mpeg',
	mpga: 'audio/mpeg',
	wav: 'audio/wav',
	ogg: 'audio/ogg',
	oga: 'audio/ogg',
	opus: 'audio/ogg',
	m4a: 'audio/mp4',
	mp4a: 'audio/mp4',
	aac: 'audio/aac',
	flac: 'audio/flac',
	weba: 'audio/webm',
	webm: 'audio/webm',
	amr: 'audio/amr',
	pcm: 'audio/pcm',
};

const VIDEO_MIME_BY_EXT: Record<string, string> = {
	mp4: 'video/mp4',
	m4v: 'video/mp4',
	webm: 'video/webm',
	mov: 'video/quicktime',
	avi: 'video/x-msvideo',
	mkv: 'video/x-matroska',
	flv: 'video/x-flv',
	wmv: 'video/x-ms-wmv',
	mpeg: 'video/mpeg',
	mpg: 'video/mpeg',
	'3gp': 'video/3gpp',
};

const EXT_BY_MIME: Record<string, string> = {
	'audio/mpeg': 'mp3',
	'audio/mp3': 'mp3',
	'audio/wav': 'wav',
	'audio/x-wav': 'wav',
	'audio/ogg': 'ogg',
	'audio/opus': 'ogg',
	'audio/mp4': 'm4a',
	'audio/x-m4a': 'm4a',
	'audio/m4a': 'm4a',
	'audio/aac': 'aac',
	'audio/flac': 'flac',
	'audio/webm': 'webm',
	'audio/amr': 'amr',
	'audio/pcm': 'pcm',
	'video/mp4': 'mp4',
	'video/webm': 'webm',
	'video/quicktime': 'mov',
	'video/x-msvideo': 'avi',
	'video/x-matroska': 'mkv',
	'video/x-flv': 'flv',
	'video/x-ms-wmv': 'wmv',
	'video/mpeg': 'mpeg',
	'video/3gpp': '3gp',
	'application/pdf': 'pdf',
	'text/plain': 'txt',
	'text/csv': 'csv',
	'text/markdown': 'md',
	'text/html': 'html',
	'application/json': 'json',
	'application/xml': 'xml',
	'text/yaml': 'yaml',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
	'application/msword': 'doc',
	'application/vnd.ms-excel': 'xls',
	'application/vnd.ms-powerpoint': 'ppt',
};

function cleanMimeType(mimeType?: string): string {
	return (mimeType || '').split(';')[0].trim().toLowerCase();
}

export function resolveFileMime(mimeType: string, ext: string): string {
	const cleanMime = cleanMimeType(mimeType);
	const cleanExt = (ext || '').replace(/^\./, '').trim().toLowerCase();
	if (cleanMime && cleanMime !== 'application/octet-stream') {
		return cleanMime;
	}
	switch (cleanExt) {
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
		case 'html':
		case 'htm':
			return 'text/html';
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
			if (cleanExt && AUDIO_MIME_BY_EXT[cleanExt]) return AUDIO_MIME_BY_EXT[cleanExt];
			if (cleanExt && VIDEO_MIME_BY_EXT[cleanExt]) return VIDEO_MIME_BY_EXT[cleanExt];
			return cleanMime || 'application/octet-stream';
	}
}

export function resolveAudioMime(mimeType: string, ext: string): string {
	const cleanMime = cleanMimeType(mimeType);
	const cleanExt = (ext || '').replace(/^\./, '').trim().toLowerCase();

	if (cleanMime === 'audio/mp3' || cleanMime === 'audio/x-mpeg') return 'audio/mpeg';
	if (cleanMime === 'audio/x-m4a' || cleanMime === 'audio/m4a') return 'audio/mp4';
	if (cleanMime === 'audio/x-wav') return 'audio/wav';
	if (cleanMime === 'audio/x-aac') return 'audio/aac';
	if (cleanMime === 'audio/x-flac') return 'audio/flac';
	if (cleanMime.startsWith('audio/')) return cleanMime;

	if (cleanExt && AUDIO_MIME_BY_EXT[cleanExt]) {
		return AUDIO_MIME_BY_EXT[cleanExt];
	}
	return 'audio/mpeg';
}

export function resolveVideoMime(mimeType: string, ext: string): string {
	const cleanMime = cleanMimeType(mimeType);
	const cleanExt = (ext || '').replace(/^\./, '').trim().toLowerCase();

	if (cleanMime === 'video/mov') return 'video/quicktime';
	if (cleanMime.startsWith('video/')) return cleanMime;

	if (cleanExt && VIDEO_MIME_BY_EXT[cleanExt]) {
		return VIDEO_MIME_BY_EXT[cleanExt];
	}
	return 'video/mp4';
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

function ensureFilenameWithExtension(
	rawName: string | undefined,
	fallbackStem: string,
	mimeType: string,
	ext?: string,
): string {
	const trimmed = (rawName || '').trim();
	if (trimmed && /\.[a-z0-9]{1,8}$/i.test(trimmed)) {
		return trimmed;
	}
	const cleanMime = cleanMimeType(mimeType);
	const cleanExt = (ext || '').replace(/^\./, '').trim().toLowerCase();
	const inferredExt =
		cleanExt ||
		EXT_BY_MIME[cleanMime] ||
		(cleanMime.includes('/') ? cleanMime.split('/')[1].replace(/^x-/, '').split('+')[0] : '');
	const stem = trimmed || fallbackStem;
	return inferredExt && inferredExt !== 'octet-stream' ? `${stem}.${inferredExt}` : stem;
}

function normalizeDataUrl(dataOrUrl: string, fallbackMime: string, mediaKind?: 'audio' | 'video' | 'file'): {
	mimeType: string;
	dataUrl: string;
} {
	const trimmed = dataOrUrl.trim();
	if (/^https?:\/\//i.test(trimmed)) {
		const normalizedMime =
			mediaKind === 'audio' || fallbackMime.startsWith('audio/')
				? resolveAudioMime(fallbackMime, '')
				: mediaKind === 'video' || fallbackMime.startsWith('video/')
					? resolveVideoMime(fallbackMime, '')
					: resolveFileMime(fallbackMime, '');
		return { mimeType: normalizedMime, dataUrl: trimmed };
	}
	const dataUrlMatch = trimmed.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
	if (dataUrlMatch) {
		const rawMime = cleanMimeType(dataUrlMatch[1]);
		const base64 = dataUrlMatch[2];
		const normalizedMime =
			mediaKind === 'audio' || rawMime.startsWith('audio/')
				? resolveAudioMime(rawMime, '')
				: mediaKind === 'video' || rawMime.startsWith('video/')
					? resolveVideoMime(rawMime, '')
					: resolveFileMime(rawMime, '');
		return { mimeType: normalizedMime, dataUrl: `data:${normalizedMime};base64,${base64}` };
	}

	const normalizedMime =
		mediaKind === 'audio' || fallbackMime.startsWith('audio/')
			? resolveAudioMime(fallbackMime, '')
			: mediaKind === 'video' || fallbackMime.startsWith('video/')
				? resolveVideoMime(fallbackMime, '')
				: resolveFileMime(fallbackMime, '');
	return { mimeType: normalizedMime, dataUrl: `data:${normalizedMime};base64,${trimmed}` };
}

/**
 * Formats binary data into the exact Vercel AI Gateway `/v1/chat/completions` multimodal schema.
 * - Images use `{ type: 'image_url', image_url: { url: 'data:<mime>;base64,...' } }`.
 * - PDFs, documents, audio, and video ALL use `{ type: 'file', file: { filename, file_data: 'data:<mime>;base64,...' } }`
 *   because Vercel AI Gateway `/v1/chat/completions` rejects `input_audio`, `video_url`, and `{ data, media_type }`.
 */
export function buildVercelMediaContent(
	binaryData: { mimeType?: string; fileExtension?: string; fileName?: string } | undefined,
	binaryDataBuffer: Buffer,
	fileName?: string,
	contentType: 'auto' | 'file' | 'image' | 'audio' | 'video' = 'auto',
): Record<string, unknown> {
	const mimeType = cleanMimeType(binaryData?.mimeType);
	const rawName = (fileName || binaryData?.fileName || '').trim();
	const ext =
		(binaryData?.fileExtension || '').replace(/^\./, '').trim().toLowerCase() ||
		(rawName.includes('.') ? rawName.split('.').pop()?.toLowerCase() : '') ||
		'';
	const base64Data = binaryDataBuffer.toString('base64');

	let targetType = contentType;
	if (targetType === 'auto') {
		if (
			mimeType.startsWith('audio/') ||
			['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'weba', 'opus', 'pcm', 'amr'].includes(ext)
		) {
			targetType = 'audio';
		} else if (
			mimeType.startsWith('video/') ||
			['mp4', 'm4v', 'webm', 'mov', 'avi', 'mkv', 'flv', 'wmv', '3gp'].includes(ext)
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

	if (targetType === 'audio') {
		const audioMime = resolveAudioMime(mimeType, ext);
		const resolvedFilename = ensureFilenameWithExtension(rawName, 'audio', audioMime, ext);
		return {
			type: 'file',
			file: {
				filename: resolvedFilename,
				file_data: `data:${audioMime};base64,${base64Data}`,
			},
		};
	}

	if (targetType === 'video') {
		const videoMime = resolveVideoMime(mimeType, ext);
		const resolvedFilename = ensureFilenameWithExtension(rawName, 'video', videoMime, ext);
		return {
			type: 'file',
			file: {
				filename: resolvedFilename,
				file_data: `data:${videoMime};base64,${base64Data}`,
			},
		};
	}

	const fileMime = resolveFileMime(mimeType, ext);
	const resolvedFilename = ensureFilenameWithExtension(rawName, 'document', fileMime, ext);
	return {
		type: 'file',
		file: {
			filename: resolvedFilename,
			file_data: `data:${fileMime};base64,${base64Data}`,
		},
	};
}

/**
 * Normalizes a single OpenAI/LangChain content part to match the strict Vercel AI Gateway
 * `/v1/chat/completions` schema (`text`, `image_url`, or `file` with `file.filename` + `file.file_data`).
 * Prevents 400 `Invalid input (param: "messages.*.content")` errors when callers (including
 * LangChain / n8n Basic LLM Chain / AI Agent) emit `input_audio`, `video_url`, non-image
 * `image_url` data URLs, legacy `file.{data,media_type}`, or LangChain `audio`/`video`/`media` parts.
 */
export function normalizeContentPartForVercelGateway(part: ContentBlock): ContentBlock {
	if (!part || typeof part !== 'object') return part;

	const preserved: Record<string, unknown> = {};
	if (part.cache_control !== undefined) preserved.cache_control = part.cache_control;
	if (part.prompt_cache_breakpoint !== undefined) {
		preserved.prompt_cache_breakpoint = part.prompt_cache_breakpoint;
	}

	if (part.type === 'text') {
		if (typeof part.text !== 'string') {
			return {
				...part,
				text: part.text == null ? '' : String(part.text),
			};
		}
		return part;
	}

	if (part.type === 'input_audio') {
		const audioObj = part.input_audio as { data?: string; format?: string } | undefined;
		if (audioObj && typeof audioObj.data === 'string' && audioObj.data.trim()) {
			const fallbackMime = resolveAudioMime('', audioObj.format || 'mp3');
			const { mimeType, dataUrl } = normalizeDataUrl(audioObj.data, fallbackMime, 'audio');
			const filename = ensureFilenameWithExtension(
				typeof part.filename === 'string' ? part.filename : undefined,
				'audio',
				mimeType,
				audioObj.format,
			);
			return {
				type: 'file',
				file: {
					filename,
					file_data: dataUrl,
				},
				...preserved,
			};
		}
		return part;
	}

	if (part.type === 'video_url') {
		const rawUrl =
			typeof part.video_url === 'string'
				? part.video_url
				: (part.video_url as { url?: string } | undefined)?.url;
		if (typeof rawUrl === 'string' && rawUrl.startsWith('data:')) {
			const { mimeType, dataUrl } = normalizeDataUrl(rawUrl, 'video/mp4', 'video');
			return {
				type: 'file',
				file: {
					filename: ensureFilenameWithExtension(undefined, 'video', mimeType),
					file_data: dataUrl,
				},
				...preserved,
			};
		}
		return part;
	}

	if (part.type === 'image_url') {
		const isStr = typeof part.image_url === 'string';
		const rawUrl = isStr
			? (part.image_url as string)
			: (part.image_url as { url?: string; detail?: string } | undefined)?.url;
		const detail =
			!isStr && typeof part.image_url === 'object' && part.image_url !== null
				? (part.image_url as { detail?: string }).detail
				: undefined;

		if (typeof rawUrl === 'string' && rawUrl.startsWith('data:')) {
			const match = rawUrl.match(/^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]+)$/i);
			if (match) {
				const rawMime = cleanMimeType(match[1]);
				if (!rawMime.startsWith('image/')) {
					const mediaKind = rawMime.startsWith('audio/')
						? 'audio'
						: rawMime.startsWith('video/')
							? 'video'
							: 'file';
					const stem = mediaKind === 'audio' ? 'audio' : mediaKind === 'video' ? 'video' : 'document';
					const { mimeType, dataUrl } = normalizeDataUrl(rawUrl, rawMime, mediaKind);
					return {
						type: 'file',
						file: {
							filename: ensureFilenameWithExtension(undefined, stem, mimeType),
							file_data: dataUrl,
						},
						...preserved,
					};
				}
			}
		}

		if (isStr) {
			return {
				type: 'image_url',
				image_url: { url: rawUrl, ...(detail ? { detail } : {}) },
				...preserved,
			};
		}
		return part;
	}

	if (part.type === 'file') {
		const nested =
			typeof part.file === 'object' && part.file !== null
				? (part.file as Record<string, unknown>)
				: undefined;

		if (nested) {
			const rawName = typeof nested.filename === 'string' ? nested.filename : undefined;
			if (typeof nested.file_data === 'string' && nested.file_data.trim()) {
				const { mimeType, dataUrl } = normalizeDataUrl(
					nested.file_data,
					String(nested.media_type || nested.mime_type || nested.mimeType || 'application/octet-stream'),
				);
				return {
					type: 'file',
					file: {
						filename: ensureFilenameWithExtension(rawName, 'document', mimeType),
						file_data: dataUrl,
					},
					...preserved,
				};
			}
			if (typeof nested.data === 'string' && nested.data.trim()) {
				const rawMime = String(
					nested.media_type || nested.mime_type || nested.mimeType || 'application/octet-stream',
				);
				const { mimeType, dataUrl } = normalizeDataUrl(nested.data, rawMime);
				return {
					type: 'file',
					file: {
						filename: ensureFilenameWithExtension(rawName, 'document', mimeType),
						file_data: dataUrl,
					},
					...preserved,
				};
			}
		}

		const flatName = typeof part.filename === 'string' ? part.filename : undefined;
		if (typeof part.file_data === 'string' && part.file_data.trim()) {
			const { mimeType, dataUrl } = normalizeDataUrl(
				part.file_data,
				String(part.media_type || part.mime_type || part.mimeType || part.mediaType || 'application/octet-stream'),
			);
			return {
				type: 'file',
				file: {
					filename: ensureFilenameWithExtension(flatName, 'document', mimeType),
					file_data: dataUrl,
				},
				...preserved,
			};
		}
		if (typeof part.data === 'string' && part.data.trim()) {
			const rawMime = String(
				part.media_type || part.mime_type || part.mimeType || part.mediaType || 'application/octet-stream',
			);
			const { mimeType, dataUrl } = normalizeDataUrl(part.data, rawMime);
			return {
				type: 'file',
				file: {
					filename: ensureFilenameWithExtension(flatName, 'document', mimeType),
					file_data: dataUrl,
				},
				...preserved,
			};
		}
		return part;
	}

	if (part.type === 'audio' || part.type === 'video' || part.type === 'media') {
		if (typeof part.data === 'string' && part.data.trim()) {
			const rawMime = cleanMimeType(
				String(part.mime_type || part.mimeType || part.media_type || part.mediaType || ''),
			);
			if (rawMime.startsWith('image/')) {
				const dataUrl = part.data.trim().startsWith('data:')
					? part.data.trim()
					: `data:${rawMime};base64,${part.data.trim()}`;
				return {
					type: 'image_url',
					image_url: { url: dataUrl },
					...preserved,
				};
			}
			const mediaKind: 'audio' | 'video' | 'file' =
				part.type === 'audio' || rawMime.startsWith('audio/')
					? 'audio'
					: part.type === 'video' || rawMime.startsWith('video/')
						? 'video'
						: 'file';
			const stem = mediaKind === 'audio' ? 'audio' : mediaKind === 'video' ? 'video' : 'document';
			const fallbackMime =
				mediaKind === 'audio'
					? resolveAudioMime(rawMime, '')
					: mediaKind === 'video'
						? resolveVideoMime(rawMime, '')
						: resolveFileMime(rawMime, '');
			const { mimeType, dataUrl } = normalizeDataUrl(part.data, fallbackMime, mediaKind);
			const rawName = typeof part.filename === 'string' ? part.filename : undefined;
			return {
				type: 'file',
				file: {
					filename: ensureFilenameWithExtension(rawName, stem, mimeType),
					file_data: dataUrl,
				},
				...preserved,
			};
		}
	}

	return part;
}

export function normalizeMessagesForVercelGateway(messages: ChatMessage[]): ChatMessage[] {
	for (const msg of messages) {
		if (!msg || typeof msg !== 'object') continue;
		if (Array.isArray(msg.content)) {
			msg.content = msg.content.map((part) => normalizeContentPartForVercelGateway(part));
		}
	}
	return messages;
}

export async function searchVercelModels(
	context: ILoadOptionsFunctions,
	options: {
		modelType?: string;
		multimodalOnly?: boolean;
		imageGenerationOnly?: boolean;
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

	if (options.imageGenerationOnly) {
		models = models.filter((m) => {
			if (!m.type) return true;
			const tags: string[] = Array.isArray(m.tags) ? m.tags : [];
			const outputs: string[] = Array.isArray(m.modalities?.output) ? m.modalities.output : [];
			return m.type === 'image' || tags.includes('image-generation') || outputs.includes('image');
		});
	} else if (options.modelType) {
		models = models.filter((m) => !m.type || m.type === options.modelType);
	}

	if (options.multimodalOnly) {
		models = models.filter((m) => {
			const inputs: string[] = Array.isArray(m.modalities?.input) ? m.modalities.input : [];
			const tags: string[] = Array.isArray(m.tags) ? m.tags : [];
			return (
				inputs.includes('image') ||
				inputs.includes('pdf') ||
				inputs.includes('file') ||
				inputs.includes('audio') ||
				inputs.includes('video') ||
				tags.includes('vision') ||
				tags.includes('file-input') ||
				tags.includes('audio-input') ||
				tags.includes('video-input')
			);
		});
	}

	let results = models.map((m) => {
		const id = String(m.id || '');
		const title = m.name && m.name !== id ? `${m.name} (${id})` : id;

		const badges: string[] = [];
		const inputRate = m.pricing?.input !== undefined ? parseFloat(m.pricing.input) : NaN;
		const outputRate = m.pricing?.output !== undefined ? parseFloat(m.pricing.output) : NaN;
		const imageRate = m.pricing?.image !== undefined ? parseFloat(m.pricing.image) : NaN;
		if (!Number.isNaN(inputRate) && !Number.isNaN(outputRate)) {
			badges.push(`$${(inputRate * 1_000_000).toFixed(2)}/$${(outputRate * 1_000_000).toFixed(2)}/1M`);
		} else if (!Number.isNaN(inputRate)) {
			badges.push(`$${(inputRate * 1_000_000).toFixed(2)}/1M`);
		} else if (!Number.isNaN(imageRate) && imageRate > 0) {
			badges.push(`$${imageRate.toFixed(3)}/img`);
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
		const raw = context.getCurrentNodeParameter('model') as any;
		model = typeof raw === 'object' && raw !== null && 'value' in raw ? String(raw.value || '') : String(raw || '');
	} catch {}
	if (!model.trim()) {
		try {
			const raw = context.getNodeParameter('model', 0) as any;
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

			const promptNum = ep.pricing?.prompt !== undefined ? parseFloat(ep.pricing.prompt) : NaN;
			const compNum = ep.pricing?.completion !== undefined ? parseFloat(ep.pricing.completion) : NaN;
			const promptPerM = !Number.isNaN(promptNum) ? (promptNum * 1_000_000).toFixed(2) : '';
			const compPerM = !Number.isNaN(compNum) ? (compNum * 1_000_000).toFixed(2) : '';
			const pricingStr = promptPerM && compPerM ? ` ($${promptPerM}/$${compPerM} per 1M)` : '';

			const cacheReadNum =
				ep.pricing?.input_cache_read !== undefined ? parseFloat(ep.pricing.input_cache_read) : NaN;
			const cacheWriteNum =
				ep.pricing?.input_cache_write !== undefined ? parseFloat(ep.pricing.input_cache_write) : NaN;
			const cacheRead = !Number.isNaN(cacheReadNum) ? `$${(cacheReadNum * 1_000_000).toFixed(2)} read` : '';
			const cacheWrite = !Number.isNaN(cacheWriteNum) ? `$${(cacheWriteNum * 1_000_000).toFixed(2)} write` : '';
			const cacheStr = cacheRead || cacheWrite ? ` | Cache: ${[cacheRead, cacheWrite].filter(Boolean).join('/')}` : '';

			const flags: string[] = [];
			if (ep.status !== undefined && ep.status !== 0) flags.push('Degraded');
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
