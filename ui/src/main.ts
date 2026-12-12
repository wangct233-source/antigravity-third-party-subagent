import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface ProviderView {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  cachedModels: string[];
  lastFetchedAt?: string;
}

interface SubagentView {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  providerId: string;
  model: string;
  priority: number;
  reasoningEffort: string;
  extraBodyJson?: string;
  mode: 'chat' | 'readonly_agent' | 'write_agent' | 'image_gen' | 'antigravity_image_gen';
  maxSteps: number;
  temperature?: number;
  imageSize?: string;
  imageQuality?: string;
  enabled: boolean;
}

interface HubState {
  version?: string;
  providers: ProviderView[];
  subagents: SubagentView[];
}

interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes: string;
  assetUrl?: string;
  assetName?: string;
}

const app = new App({ name: 'Subagent Hub', version: '0.2.0' }, {});
let state: HubState = { providers: [], subagents: [] };
let pendingUpdate: UpdateInfo | null = null;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

let toastTimer: number | undefined;
function showToast(msg: string, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.add('hidden'), 4500);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function priorityBadge(p: number): string {
  if (p >= 80) return `<span class="pill pill-p0">P0 · ${p}</span>`;
  if (p >= 45) return `<span class="pill pill-p1">P1 · ${p}</span>`;
  return `<span class="pill pill-p2">P2 · ${p}</span>`;
}

function modeLabel(mode: string): string {
  if (mode === 'chat') return '纯对话';
  if (mode === 'readonly_agent') return '只读检索';
  if (mode === 'image_gen') return '第三方生图';
  if (mode === 'antigravity_image_gen') return '反重力内置生图';
  return '读写执行';
}

function reasoningLabel(r: string): string {
  if (!r || r === 'default') return '默认思考';
  return `思考: ${r}`;
}

async function callAppTool<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const text = res.content?.map((c) => ('text' in c ? c.text : '')).join('\n') || 'Tool error';
    throw new Error(text);
  }
  return (res.structuredContent ?? {}) as T;
}

function applyState(next: Partial<HubState> | undefined) {
  if (!next) return;
  if (next.version) {
    $('app-version').textContent = `v${next.version}`;
  }
  if (Array.isArray(next.providers)) state.providers = next.providers;
  if (Array.isArray(next.subagents)) state.subagents = next.subagents;
  renderAll();
}

function renderAll() {
  renderSubagents();
  renderProviders();
  renderProviderDropdown();
  renderTestDropdown();
}

function renderProviderDropdown() {
  const select = $<HTMLSelectElement>('sa-provider');
  const current = select.value;
  if (state.providers.length === 0) {
    select.innerHTML = '<option value="">请先添加 API 服务商</option>';
    return;
  }
  select.innerHTML = state.providers
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    .join('');
  if (current && state.providers.some((p) => p.id === current)) {
    select.value = current;
  }
  updateModelDatalist();
}

function updateModelDatalist() {
  const providerId = $<HTMLSelectElement>('sa-provider').value;
  const provider = state.providers.find((p) => p.id === providerId);
  const datalist = $<HTMLDataListElement>('sa-model-list');
  const models = provider?.cachedModels ?? [];
  datalist.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
}

function renderTestDropdown() {
  const select = $<HTMLSelectElement>('test-agent-select');
  const current = select.value;
  if (state.subagents.length === 0) {
    select.innerHTML = '<option value="">暂无可用子代理</option>';
    return;
  }
  select.innerHTML = state.subagents
    .map(
      (s) =>
        `<option value="${escapeHtml(s.id)}">[P:${s.priority}] ${escapeHtml(s.name)} (${escapeHtml(s.model)})${s.enabled ? '' : ' [已停用]'}</option>`,
    )
    .join('');
  if (current && state.subagents.some((s) => s.id === current)) {
    select.value = current;
  }
}

function renderSubagents() {
  $('subagent-count').textContent = String(state.subagents.length);
  const container = $('subagent-list');
  if (state.subagents.length === 0) {
    container.innerHTML =
      '<div class="empty-state">尚未创建子代理。请先在「API 服务商」中添加接口，再点击右上角「+ 新建子代理」。</div>';
    return;
  }

  const providerMap = new Map(state.providers.map((p) => [p.id, p]));
  container.innerHTML = state.subagents
    .map((s) => {
      const pv = providerMap.get(s.providerId);
      return `
        <div class="card item-card ${s.enabled ? '' : 'disabled-card'}">
          <div class="item-main">
            <div class="item-title-row">
              ${priorityBadge(s.priority)}
              <span class="item-title">${escapeHtml(s.name)}</span>
              <span class="pill">${escapeHtml(modeLabel(s.mode))}</span>
              <span class="pill">${escapeHtml(reasoningLabel(s.reasoningEffort))}</span>
              ${s.enabled ? '' : '<span class="pill">已停用</span>'}
            </div>
            <p class="item-desc">${escapeHtml(s.description)}</p>
            <div class="item-meta">
              <span>服务商: ${escapeHtml(s.mode === 'antigravity_image_gen' ? '反重力账号内置' : (pv?.name ?? '未关联'))}</span>
              <span>模型: <code>${escapeHtml(s.model)}</code></span>
              ${s.mode === 'antigravity_image_gen' ? '<span>无需 API Key</span>' : `<span>最大步数: ${s.maxSteps}</span>`}
            </div>
          </div>
          <div class="item-actions">
            <button class="btn btn-sm" data-action="toggle-sa" data-id="${escapeHtml(s.id)}">${s.enabled ? '停用' : '启用'}</button>
            <button class="btn btn-sm" data-action="edit-sa" data-id="${escapeHtml(s.id)}">编辑</button>
            <button class="btn btn-sm btn-danger" data-action="delete-sa" data-id="${escapeHtml(s.id)}">删除</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderProviders() {
  $('provider-count').textContent = String(state.providers.length);
  const container = $('provider-list');
  if (state.providers.length === 0) {
    container.innerHTML =
      '<div class="empty-state">尚未添加任何 OpenAI 兼容 API 服务商，点击右上角「+ 添加服务商」。</div>';
    return;
  }

  container.innerHTML = state.providers
    .map((p) => {
      const count = p.cachedModels?.length ?? 0;
      return `
        <div class="card item-card">
          <div class="item-main">
            <div class="item-title-row">
              <span class="item-title">${escapeHtml(p.name)}</span>
              <span class="pill">${count} 个已缓存模型</span>
            </div>
            <div class="item-meta">
              <span>Base URL: <code>${escapeHtml(p.baseUrl)}</code></span>
              <span>Key: <code>${escapeHtml(p.apiKeyMasked || '未填写')}</code></span>
            </div>
          </div>
          <div class="item-actions">
            <button class="btn btn-sm" data-action="fetch-pv" data-id="${escapeHtml(p.id)}">拉取模型</button>
            <button class="btn btn-sm" data-action="edit-pv" data-id="${escapeHtml(p.id)}">编辑</button>
            <button class="btn btn-sm btn-danger" data-action="delete-pv" data-id="${escapeHtml(p.id)}">删除</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function syncSubagentModeVisibility() {
  const mode = $<HTMLSelectElement>('sa-mode').value;
  const isBuiltinImage = mode === 'antigravity_image_gen';
  $('sa-provider-row').classList.toggle('hidden', isBuiltinImage);
  $<HTMLSelectElement>('sa-provider').required = !isBuiltinImage;
  $<HTMLInputElement>('sa-model').required = !isBuiltinImage;
  $('sa-image-options').classList.toggle('hidden', mode !== 'image_gen');
}

function openSubagentForm(existing?: SubagentView) {
  $('subagent-form-title').textContent = existing ? '编辑子代理' : '新建子代理';
  $<HTMLInputElement>('sa-id').value = existing?.id ?? '';
  $<HTMLInputElement>('sa-name').value = existing?.name ?? '';
  $<HTMLInputElement>('sa-priority').value = String(existing?.priority ?? 60);
  $<HTMLInputElement>('sa-desc').value = existing?.description ?? '';
  $<HTMLSelectElement>('sa-provider').value = existing?.providerId ?? (state.providers[0]?.id ?? '');
  updateModelDatalist();
  $<HTMLInputElement>('sa-model').value = existing?.model ?? '';
  $<HTMLSelectElement>('sa-reasoning').value = existing?.reasoningEffort ?? 'default';
  const defaultMode = existing?.mode ?? (state.providers.length === 0 ? 'antigravity_image_gen' : 'readonly_agent');
  $<HTMLSelectElement>('sa-mode').value = defaultMode;
  $<HTMLSelectElement>('sa-image-size').value = existing?.imageSize ?? 'auto';
  $<HTMLSelectElement>('sa-image-quality').value = existing?.imageQuality ?? 'auto';
  syncSubagentModeVisibility();
  $<HTMLInputElement>('sa-max-steps').value = String(existing?.maxSteps ?? 10);
  $<HTMLInputElement>('sa-temp').value =
    existing?.temperature !== undefined ? String(existing.temperature) : '';
  $<HTMLInputElement>('sa-extra').value = existing?.extraBodyJson ?? '';
  $<HTMLTextAreaElement>('sa-system').value = existing?.systemPrompt ?? '';
  $<HTMLInputElement>('sa-enabled').checked = existing?.enabled ?? true;
  $('subagent-form-card').classList.remove('hidden');
}

function openProviderForm(existing?: ProviderView) {
  $('provider-form-title').textContent = existing ? '编辑 API 服务商' : '添加 API 服务商';
  $<HTMLInputElement>('pv-id').value = existing?.id ?? '';
  $<HTMLInputElement>('pv-name').value = existing?.name ?? '';
  $<HTMLInputElement>('pv-url').value = existing?.baseUrl ?? 'https://api.openai.com/v1';
  $<HTMLInputElement>('pv-key').value = '';
  $('pv-key-hint').textContent = existing?.hasApiKey
    ? `（已保存: ${existing.apiKeyMasked}，留空则保持不变）`
    : '';
  $('pv-fetched-preview').classList.add('hidden');
  $('pv-fetched-preview').innerHTML = '';
  $('provider-form-card').classList.remove('hidden');
}

function switchTab(tabName: string) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', (btn as HTMLElement).dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = (btn as HTMLElement).dataset.tab;
      if (t) switchTab(t);
    });
  });

  $('btn-new-subagent').addEventListener('click', () => openSubagentForm());

  $('btn-check-update').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('btn-check-update');
    btn.disabled = true;
    btn.textContent = '检查中...';
    try {
      const info = await callAppTool<UpdateInfo>('app_check_update');
      $('app-version').textContent = `v${info.currentVersion}`;
      if (info.hasUpdate) {
        pendingUpdate = info;
        $('update-title').textContent = `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}）`;
        $('update-notes').textContent = info.releaseNotes
          ? info.releaseNotes.split(/\r?\n/).slice(0, 2).join(' ')
          : '点击右侧按钮一键热更新。';
        $('update-banner').classList.remove('hidden');
      } else {
        $('update-banner').classList.add('hidden');
        showToast(`当前已是最新版本 v${info.currentVersion}。`);
      }
    } catch (err) {
      showToast(`检查更新失败: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '检查更新';
    }
  });

  $('btn-dismiss-update').addEventListener('click', () => {
    $('update-banner').classList.add('hidden');
  });

  $('btn-apply-update').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('btn-apply-update');
    btn.disabled = true;
    btn.textContent = '更新中...';
    try {
      const res = await callAppTool<{ updatedTo: string; restartedMcp: boolean }>(
        'app_apply_update',
        pendingUpdate?.assetUrl ? { assetUrl: pendingUpdate.assetUrl } : {},
      );
      $('app-version').textContent = `v${res.updatedTo}`;
      $('update-banner').classList.add('hidden');
      showToast(
        res.restartedMcp
          ? `已热更新至 v${res.updatedTo}，服务端已自动重载，重新打开面板即可生效。`
          : `已热更新至 v${res.updatedTo}！前端已就绪，请在 MCP Servers 中刷新一次或重开窗口使服务端生效。`,
      );
    } catch (err) {
      showToast(`热更新失败: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即热更新';
    }
  });
  $('btn-cancel-subagent').addEventListener('click', () =>
    $('subagent-form-card').classList.add('hidden'),
  );
  $('btn-new-provider').addEventListener('click', () => openProviderForm());
  $('btn-cancel-provider').addEventListener('click', () =>
    $('provider-form-card').classList.add('hidden'),
  );

  document.querySelectorAll('[data-prio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $<HTMLInputElement>('sa-priority').value = (btn as HTMLElement).dataset.prio ?? '60';
    });
  });

  $('sa-provider').addEventListener('change', updateModelDatalist);
  $('sa-mode').addEventListener('change', syncSubagentModeVisibility);

  $('btn-sa-fetch-models').addEventListener('click', async () => {
    const providerId = $<HTMLSelectElement>('sa-provider').value;
    if (!providerId) return;
    try {
      showToast('正在拉取模型列表...');
      const res = await callAppTool<{ models: string[]; state: HubState }>('app_fetch_models', {
        providerId,
      });
      applyState(res.state);
      updateModelDatalist();
      showToast(`已拉取 ${res.models.length} 个模型，可在输入框下拉选择。`);
    } catch (err) {
      showToast(`拉取模型失败: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  });

  $('subagent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const tempVal = $<HTMLInputElement>('sa-temp').value.trim();
    const extraVal = $<HTMLInputElement>('sa-extra').value.trim();
    if (extraVal) {
      try {
        JSON.parse(extraVal);
      } catch {
        showToast('自定义扩展参数必须是合法 JSON 格式', true);
        return;
      }
    }
    const mode = $<HTMLSelectElement>('sa-mode').value;
    if (mode !== 'antigravity_image_gen' && !$<HTMLSelectElement>('sa-provider').value) {
      showToast('请先在「API 服务商」中添加至少一个第三方接口。', true);
      return;
    }
    try {
      const next = await callAppTool<HubState>('app_save_subagent', {
        id: $<HTMLInputElement>('sa-id').value || undefined,
        name: $<HTMLInputElement>('sa-name').value,
        priority: Number($<HTMLInputElement>('sa-priority').value),
        description: $<HTMLInputElement>('sa-desc').value,
        providerId: mode === 'antigravity_image_gen' ? 'antigravity-builtin' : $<HTMLSelectElement>('sa-provider').value,
        model: mode === 'antigravity_image_gen' ? 'image-generator' : $<HTMLInputElement>('sa-model').value,
        reasoningEffort: $<HTMLSelectElement>('sa-reasoning').value,
        mode,
        maxSteps: Number($<HTMLInputElement>('sa-max-steps').value),
        temperature: tempVal ? Number(tempVal) : undefined,
        imageSize:
          $<HTMLSelectElement>('sa-mode').value === 'image_gen'
            ? $<HTMLSelectElement>('sa-image-size').value
            : undefined,
        imageQuality:
          $<HTMLSelectElement>('sa-mode').value === 'image_gen'
            ? $<HTMLSelectElement>('sa-image-quality').value
            : undefined,
        extraBodyJson: extraVal || undefined,
        systemPrompt: $<HTMLTextAreaElement>('sa-system').value,
        enabled: $<HTMLInputElement>('sa-enabled').checked,
      });
      applyState(next);
      $('subagent-form-card').classList.add('hidden');
      showToast('子代理已保存。');
    } catch (err) {
      showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  });

  $('provider-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const next = await callAppTool<HubState>('app_save_provider', {
        id: $<HTMLInputElement>('pv-id').value || undefined,
        name: $<HTMLInputElement>('pv-name').value,
        baseUrl: $<HTMLInputElement>('pv-url').value,
        apiKey: $<HTMLInputElement>('pv-key').value || undefined,
      });
      applyState(next);
      $('provider-form-card').classList.add('hidden');
      showToast('API 服务商已保存。');
    } catch (err) {
      showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  });

  $('btn-pv-test-fetch').addEventListener('click', async () => {
    const providerId = $<HTMLInputElement>('pv-id').value || undefined;
    const baseUrl = $<HTMLInputElement>('pv-url').value.trim();
    const apiKey = $<HTMLInputElement>('pv-key').value.trim();
    if (!baseUrl) {
      showToast('请先填写 Base URL', true);
      return;
    }
    try {
      showToast('正在连接并拉取模型...');
      const res = await callAppTool<{ models: string[]; state?: HubState }>('app_fetch_models', {
        providerId,
        baseUrl,
        apiKey: apiKey || undefined,
      });
      if (res.state) applyState(res.state);
      const preview = $('pv-fetched-preview');
      preview.classList.remove('hidden');
      preview.innerHTML = `
        <strong>连接成功，共发现 ${res.models.length} 个模型：</strong>
        <div class="model-tags">
          ${res.models
            .slice(0, 60)
            .map((m) => `<span class="model-tag">${escapeHtml(m)}</span>`)
            .join('')}
          ${res.models.length > 60 ? `<span class="model-tag">...等 ${res.models.length} 个</span>` : ''}
        </div>
      `;
      showToast(`成功拉取 ${res.models.length} 个模型。`);
    } catch (err) {
      showToast(`拉取失败: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  });

  $('subagent-list').addEventListener('click', async (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;
    if (!id) return;
    const sa = state.subagents.find((s) => s.id === id);
    if (!sa) return;

    if (action === 'edit-sa') {
      openSubagentForm(sa);
    } else if (action === 'toggle-sa') {
      const next = await callAppTool<HubState>('app_save_subagent', {
        ...sa,
        enabled: !sa.enabled,
      });
      applyState(next);
      showToast(`${sa.name} 已${sa.enabled ? '停用' : '启用'}。`);
    } else if (action === 'delete-sa') {
      const next = await callAppTool<HubState>('app_delete_subagent', { id });
      applyState(next);
      showToast(`已删除子代理 ${sa.name}。`);
    }
  });

  $('provider-list').addEventListener('click', async (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;
    if (!id) return;
    const pv = state.providers.find((p) => p.id === id);
    if (!pv) return;

    if (action === 'edit-pv') {
      openProviderForm(pv);
    } else if (action === 'fetch-pv') {
      try {
        showToast(`正在拉取 ${pv.name} 的模型列表...`);
        const res = await callAppTool<{ models: string[]; state: HubState }>('app_fetch_models', {
          providerId: pv.id,
        });
        applyState(res.state);
        showToast(`${pv.name} 共拉取到 ${res.models.length} 个模型。`);
      } catch (err) {
        showToast(`拉取失败: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    } else if (action === 'delete-pv') {
      const next = await callAppTool<HubState>('app_delete_provider', { id });
      applyState(next);
      showToast(`已删除服务商 ${pv.name}。`);
    }
  });

  $('btn-run-test').addEventListener('click', async () => {
    const agentId = $<HTMLSelectElement>('test-agent-select').value;
    const prompt = $<HTMLTextAreaElement>('test-prompt').value.trim();
    if (!agentId || !prompt) {
      showToast('请选择子代理并输入测试提示词。', true);
      return;
    }
    const btn = $<HTMLButtonElement>('btn-run-test');
    btn.disabled = true;
    btn.textContent = '请求中...';
    try {
      const res = await callAppTool<{
        agentName: string;
        model: string;
        content: string;
        reasoningContent?: string;
        generatedImages?: Array<{
          filePath: string;
          mimeType: string;
          revisedPrompt?: string;
          dataUrl?: string;
        }>;
        durationMs: number;
        usage: { total_tokens: number };
      }>('app_test_subagent', { agentId, prompt });

      $('test-result-card').classList.remove('hidden');
      $('test-result-meta').textContent =
        `子代理: ${res.agentName} | 模型: ${res.model} | 耗时: ${res.durationMs}ms | Tokens: ${res.usage?.total_tokens ?? 0}`;
      if (res.reasoningContent) {
        $('test-reasoning-wrap').classList.remove('hidden');
        $('test-reasoning-text').textContent = res.reasoningContent;
      } else {
        $('test-reasoning-wrap').classList.add('hidden');
      }
      $('test-result-text').textContent = res.content || '(空响应)';

      const imgGrid = $('test-image-grid');
      if (res.generatedImages && res.generatedImages.length > 0) {
        imgGrid.classList.remove('hidden');
        imgGrid.innerHTML = res.generatedImages
          .map(
            (img) => `
              <div class="image-card">
                ${img.dataUrl ? `<img src="${img.dataUrl}" alt="Generated image" />` : ''}
                <div class="image-path">${escapeHtml(img.filePath)}</div>
              </div>
            `,
          )
          .join('');
      } else {
        imgGrid.classList.add('hidden');
        imgGrid.innerHTML = '';
      }
    } catch (err) {
      showToast(`测试失败: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = '发送测试';
    }
  });
}

async function init() {
  bindEvents();

  app.ontoolresult = (result) => {
    if (result.structuredContent) {
      applyState(result.structuredContent as Partial<HubState>);
    }
  };
  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };

  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  try {
    const fresh = await callAppTool<HubState>('app_get_state');
    applyState(fresh);
  } catch {
    // Ignore if toolresult already populated state
  }
}

init();
