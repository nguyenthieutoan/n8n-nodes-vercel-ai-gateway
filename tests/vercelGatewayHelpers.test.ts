import {
	applyCacheControlToMessages,
	buildVercelGatewayPayload,
	buildVercelMediaContent,
	createVercelGatewayFetch,
	extractMediaUrls,
	fixEmptyToolCallArguments,
	normalizeBaseUrl,
	normalizeMessagesForVercelGateway,
} from '../nodes/shared/vercelGatewayHelpers';

describe('vercelGatewayHelpers', () => {
	describe('normalizeBaseUrl', () => {
		it('uses default Vercel AI Gateway URL and trims trailing slashes', () => {
			expect(normalizeBaseUrl()).toBe('https://ai-gateway.vercel.sh/v1');
			expect(normalizeBaseUrl('https://custom.gateway.dev/v1///')).toBe('https://custom.gateway.dev/v1');
		});
	});

	describe('buildVercelGatewayPayload', () => {
		it('builds gateway auto caching, soft provider order, fallbacks, compliance, and session affinity', () => {
			const compiled = buildVercelGatewayPayload(
				{
					providerEndpoint: 'bedrock',
					providerPinningMode: 'prefer_order',
					customProviderOrder: 'anthropic, vertexAnthropic',
					fallbackModels: 'openai/gpt-4o-mini, google/gemini-2.5-flash',
					providerSort: 'ttft',
					zeroDataRetention: true,
					disallowPromptTraining: true,
					headquarters: 'US, GB',
					requiredCapabilities: ['tool-use', 'vision'],
					sessionId: 'sess-abc-123',
					sessionAffinity: true,
					user: 'user-99',
					tags: 'team:ai, env:prod',
					safetyIdentifier: 'x'.repeat(80),
					reasoningEffort: 'high',
					providerTimeoutsJson: '{"openai": 15000}',
				},
				{ strategy: 'auto', ttl: '5m' },
			);

			expect(compiled.gateway).toEqual({
				order: ['bedrock', 'anthropic', 'vertexAnthropic'],
				sort: 'ttft',
				models: ['openai/gpt-4o-mini', 'google/gemini-2.5-flash'],
				zeroDataRetention: true,
				disallowPromptTraining: true,
				headquarters: ['US', 'GB'],
				has: ['tool-use', 'vision'],
				sessionId: 'sess-abc-123',
				user: 'user-99',
				tags: ['team:ai', 'env:prod'],
				safetyIdentifier: 'x'.repeat(64),
				providerTimeouts: { byok: { openai: 15000 } },
				caching: 'auto',
			});
			expect(compiled.topLevel).toEqual({
				safety_identifier: 'x'.repeat(64),
				reasoning_effort: 'high',
			});
			expect(compiled.headers).toEqual({
				'x-session-id': 'sess-abc-123',
			});
		});

		it('defaults providerEndpoint to soft gateway.order when providerPinningMode is omitted', () => {
			const compiled = buildVercelGatewayPayload({ providerEndpoint: 'vertex' });
			expect(compiled.gateway).toEqual({ order: ['vertex'] });
		});

		it('puts selected provider into gateway.only when strict_only is chosen and supports sessionAffinity=false', () => {
			const compiled = buildVercelGatewayPayload(
				{
					providerEndpoint: 'anthropic',
					providerPinningMode: 'strict_only',
					sessionAffinity: false,
				},
				{ strategy: 'off', ttl: '5m' },
				'default-sess',
			);

			expect(compiled.gateway).toEqual({
				only: ['anthropic'],
				sessionId: 'default-sess',
				sessionAffinity: false,
			});
			expect(compiled.topLevel).toEqual({});
			expect(compiled.headers['x-session-id']).toBe('default-sess');
		});
	});

	describe('applyCacheControlToMessages', () => {
		it('injects 1h TTL cache_control onto system messages in manual_system mode', () => {
			const messages: any[] = [
				{ role: 'system', content: 'Long system instructions' },
				{ role: 'user', content: 'Hello' },
			];

			applyCacheControlToMessages(messages, { strategy: 'manual_system', ttl: '1h' });

			expect(messages[0].content).toEqual([
				{
					type: 'text',
					text: 'Long system instructions',
					cache_control: { type: 'ephemeral', ttl: '1h' },
				},
			]);
			expect(messages[1].content).toBe('Hello');
		});

		it('injects cache_control onto system and ONLY the last user message in manual_system_and_user mode', () => {
			const messages: any[] = [
				{ role: 'system', content: 'Sys' },
				{ role: 'user', content: 'Turn 1' },
				{ role: 'assistant', content: 'Reply 1' },
				{ role: 'user', content: 'Turn 2' },
			];

			applyCacheControlToMessages(messages, { strategy: 'manual_system_and_user', ttl: '5m' });

			expect(messages[0].content[0].cache_control).toEqual({ type: 'ephemeral' });
			expect(messages[1].content).toBe('Turn 1');
			expect(messages[3].content[0].cache_control).toEqual({ type: 'ephemeral' });
		});

		it('leaves messages unmodified in auto or off strategy', () => {
			const messages: any[] = [
				{ role: 'system', content: 'Sys' },
				{ role: 'user', content: 'Hi' },
			];
			applyCacheControlToMessages(messages, { strategy: 'auto', ttl: '5m' });
			expect(messages[0].content).toBe('Sys');
		});
	});

	describe('fixEmptyToolCallArguments & createVercelGatewayFetch', () => {
		it('fixes empty string and plain object tool call arguments', () => {
			const payload = {
				choices: [
					{
						message: {
							tool_calls: [
								{ function: { name: 'a', arguments: '' } },
								{ function: { name: 'b', arguments: { x: 1 } } },
							],
						},
					},
				],
			};
			expect(fixEmptyToolCallArguments(payload)).toBe(true);
			expect(payload.choices[0].message.tool_calls[0].function.arguments).toBe('{}');
			expect(payload.choices[0].message.tool_calls[1].function.arguments).toBe('{"x":1}');
		});

		it('injects gateway options and header into outgoing fetch and repairs response tool args', async () => {
			const mockBaseFetch = jest.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						choices: [{ message: { tool_calls: [{ function: { name: 'search', arguments: '' } }] } }],
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } },
				),
			);

			const compiled = buildVercelGatewayPayload(
				{ zeroDataRetention: true, sessionId: 's-1', fallbackModels: 'google/gemini-2.5-flash' },
				{ strategy: 'auto', ttl: '5m' },
			);

			const wrappedFetch = createVercelGatewayFetch(mockBaseFetch as any, compiled, {
				strategy: 'auto',
				ttl: '5m',
			});

			const res = await wrappedFetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					model: 'anthropic/claude-sonnet-4.6',
					messages: [{ role: 'user', content: 'Ping' }],
				}),
			});

			const sentInit = mockBaseFetch.mock.calls[0][1];
			expect(new Headers(sentInit.headers).get('x-session-id')).toBe('s-1');
			const sentBody = JSON.parse(sentInit.body);
			expect(sentBody.caching).toBeUndefined();
			expect(sentBody.providerOptions.gateway).toEqual({
				models: ['google/gemini-2.5-flash'],
				zeroDataRetention: true,
				sessionId: 's-1',
				caching: 'auto',
			});

			const parsedRes = await res.json();
			expect(parsedRes.choices[0].message.tool_calls[0].function.arguments).toBe('{}');
		});
	});

	describe('extractMediaUrls & buildVercelMediaContent', () => {
		it('preserves presigned URLs with query params and commas while splitting lists cleanly', () => {
			const presigned = 'https://cdn.example.com/file.pdf?X-Signature=abc,def&Expires=999';
			expect(extractMediaUrls(presigned)).toEqual([presigned]);
			expect(extractMediaUrls('["https://a.com/1.png", "https://a.com/2.png"]')).toEqual([
				'https://a.com/1.png',
				'https://a.com/2.png',
			]);
			expect(extractMediaUrls('https://a.com/1.pdf\nhttps://a.com/2.pdf')).toEqual([
				'https://a.com/1.pdf',
				'https://a.com/2.pdf',
			]);
		});

		it('formats PDFs and documents using Vercel Chat Completions file.filename + file.file_data schema', () => {
			const buf = Buffer.from('%PDF-1.4 test content', 'utf8');
			const part = buildVercelMediaContent(
				{ mimeType: 'application/pdf', fileExtension: 'pdf', fileName: 'invoice.pdf' },
				buf,
				'invoice.pdf',
				'auto',
			);

			expect(part).toEqual({
				type: 'file',
				file: {
					filename: 'invoice.pdf',
					file_data: `data:application/pdf;base64,${buf.toString('base64')}`,
				},
			});
		});

		it('formats images as image_url and audio/video as Vercel Chat Completions file parts', () => {
			const buf = Buffer.from('raw-bytes');
			const b64 = buf.toString('base64');

			expect(
				buildVercelMediaContent({ mimeType: 'image/png' }, buf, 'pic.png', 'auto'),
			).toEqual({
				type: 'image_url',
				image_url: { url: `data:image/png;base64,${b64}` },
			});
			expect(
				buildVercelMediaContent({ mimeType: 'audio/mpeg', fileExtension: 'mp3' }, buf, 'clip.mp3', 'auto'),
			).toEqual({
				type: 'file',
				file: {
					filename: 'clip.mp3',
					file_data: `data:audio/mpeg;base64,${b64}`,
				},
			});
			expect(
				buildVercelMediaContent({ mimeType: 'audio/mp3' }, buf, 'data', 'audio'),
			).toEqual({
				type: 'file',
				file: {
					filename: 'data.mp3',
					file_data: `data:audio/mpeg;base64,${b64}`,
				},
			});
			expect(
				buildVercelMediaContent({ mimeType: 'video/mp4', fileExtension: 'mp4' }, buf, 'clip.mp4', 'auto'),
			).toEqual({
				type: 'file',
				file: {
					filename: 'clip.mp4',
					file_data: `data:video/mp4;base64,${b64}`,
				},
			});
		});
	});

	describe('normalizeMessagesForVercelGateway', () => {
		it('converts input_audio, video_url, non-image image_url, legacy file, and LangChain media parts to Vercel file schema', () => {
			const b64 = Buffer.from('sample-media').toString('base64');
			const messages: any[] = [
				{ role: 'system', content: 'Describe media.' },
				{
					role: 'user',
					content: [
						{ type: 'text', text: null },
						{ type: 'input_audio', input_audio: { data: b64, format: 'mp3' } },
						{ type: 'video_url', video_url: { url: `data:video/mp4;base64,${b64}` } },
						{ type: 'image_url', image_url: { url: `data:audio/ogg;base64,${b64}` } },
						{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
						{ type: 'file', file: { data: b64, media_type: 'application/pdf', filename: 'doc.pdf' } },
						{ type: 'audio', source_type: 'base64', mime_type: 'audio/mp3', data: b64 },
					],
				},
			];

			normalizeMessagesForVercelGateway(messages);

			expect(messages[1].content).toEqual([
				{ type: 'text', text: '' },
				{ type: 'file', file: { filename: 'audio.mp3', file_data: `data:audio/mpeg;base64,${b64}` } },
				{ type: 'file', file: { filename: 'video.mp4', file_data: `data:video/mp4;base64,${b64}` } },
				{ type: 'file', file: { filename: 'audio.ogg', file_data: `data:audio/ogg;base64,${b64}` } },
				{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } },
				{ type: 'file', file: { filename: 'doc.pdf', file_data: `data:application/pdf;base64,${b64}` } },
				{ type: 'file', file: { filename: 'audio.mp3', file_data: `data:audio/mpeg;base64,${b64}` } },
			]);
		});

		it('normalizes input_audio inside createVercelGatewayFetch before POSTing to Vercel AI Gateway', async () => {
			const b64 = Buffer.from('voice-note').toString('base64');
			const mockBaseFetch = jest.fn().mockResolvedValue(
				new Response(JSON.stringify({ choices: [{ message: { content: 'Transcribed' } }] }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
			);

			const compiled = buildVercelGatewayPayload({}, { strategy: 'auto', ttl: '5m' });
			const wrappedFetch = createVercelGatewayFetch(mockBaseFetch as any, compiled, {
				strategy: 'auto',
				ttl: '5m',
			});

			await wrappedFetch('https://ai-gateway.vercel.sh/v1/chat/completions', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					model: 'google/gemini-2.5-flash',
					messages: [
						{ role: 'system', content: 'You analyze audio.' },
						{
							role: 'user',
							content: [
								{ type: 'text', text: 'What is in this audio?' },
								{ type: 'input_audio', input_audio: { data: b64, format: 'wav' } },
							],
						},
					],
				}),
			});

			const sentBody = JSON.parse(mockBaseFetch.mock.calls[0][1].body);
			expect(sentBody.messages[1].content[1]).toEqual({
				type: 'file',
				file: {
					filename: 'audio.wav',
					file_data: `data:audio/wav;base64,${b64}`,
				},
			});
		});
	});
});
