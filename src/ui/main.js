import { App } from '@modelcontextprotocol/ext-apps';

const EFFORT_LABELS = {
  none: { zh: '无推理', desc: '关闭额外推理思考，极致速度响应。' },
  minimal: { zh: '极简', desc: '极少推理步数，适合简单直接问答。' },
  low: { zh: '轻度', desc: '快速响应与轻量推理，适合明确改动与小脚本。' },
  medium: { zh: '均衡', desc: '速度与推理深度均衡，适合大多数日常开发与重构任务。' },
  high: { zh: '深度', desc: '更高推理深度，适合复杂架构、多文件修改与疑难调试。' },
  xhigh: { zh: '超深', desc: '超高深度推演，适合高复杂度系统设计与疑难排错。' },
  max: { zh: '极限', desc: '极限深度思考，针对最困难的工程与算法问题。' },
  ultra: { zh: '终极', desc: '最高深度推理并启用自动任务拆解委派。' },
};

const DSH_STANDARD_EFFORTS = ['off', 'low', 'high', 'max'];
const DSH_EFFORT_DETAILS = {
  off: ['不思考', '默认 · 纯执行', '关闭思考链，直接执行任务。适用于 DeepSeek 官方渠道与 Qwen 等第三方渠道。'],
  minimal: ['极简', '模型自定义', '采用模型配置的极简思考档位。'],
  low: ['轻思考', '替补推荐', '轻度思考。适合 Codex 额度不足时，由 DSH 接手已拆解的中等任务，兼顾速度和思考耗时。'],
  medium: ['均衡', '模型自定义', '采用模型配置的中等思考档位。'],
  high: ['深度', '慎防过思', '开启深度思考，适合需要较多推理的任务，思考耗时可能增加。'],
  xhigh: ['超深', '模型自定义', '采用模型配置的超深思考档位。'],
  max: ['极限', '极深推理', '使用最高思考档位，单轮思考更容易触发超时熔断。'],
};

const app = new App({ name: 'antigravity-codex-dsh-desk', version: '1.4.0' }, {});
let state = null;
let busy = false;
let toastTimer = null;
let countdownTimer = null;
let userPickedTheme = false;
let userPickedAgentTab = false;
let refreshingDshPricing = false;
let dshPricingDay;
const beijingDay = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });

const $ = (id) => document.getElementById(id);
const bannerWrap = $('bannerWrap');
const bannerImg = $('bannerImg');
const bannerDragHint = $('bannerDragHint');
const DEFAULT_BANNER_SRC = bannerImg.getAttribute('src');
const DEFAULT_BANNER_HINT = bannerDragHint.textContent;
const DEFAULT_BANNER_POSITION = Object.freeze({ x: 50, y: 50, scale: 1 });
const CUSTOM_BANNER_POSITION = Object.freeze({ x: 50, y: 50, scale: 1 });
const MAX_BANNER_SCALE = 2.5;
const BANNER_ZOOM_STEP = 0.1;
let bannerDataUrl = null;
let savedBannerPosition = DEFAULT_BANNER_POSITION;
let bannerPosition = savedBannerPosition;
let bannerDrag = null;
let bannerHintTimer;
let savingBannerPosition = false;
let replacingBanner = false;

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

function formatClock(tsSec) {
  if (!tsSec) return '--';
  const d = new Date(tsSec * 1000);
  if (Number.isNaN(d.getTime())) return '--';
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}/${day} ${hh}:${mm}`;
}

function formatCountdown(tsSec) {
  if (!tsSec) return '重置时间未知';
  const diffMs = tsSec * 1000 - Date.now();
  if (diffMs <= 0) return '窗口已到期重置';
  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `约 ${days} 天 ${hours} 小时后重置`;
  if (hours > 0) return `约 ${hours} 小时 ${mins} 分钟后重置`;
  return `约 ${Math.max(1, mins)} 分钟后重置`;
}

function formatUpdatedAt(iso) {
  if (!iso) return '尚未检测到本地额度记录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '已读取';
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `更新于 ${m}/${day} ${hh}:${mm}`;
}

function healthInfo(remain, expired) {
  if (expired) return { text: '已重置', cls: '' };
  if (remain == null) return { text: '无数据', cls: '' };
  if (remain >= 50) return { text: '充裕', cls: '' };
  if (remain >= 20) return { text: '偏低', cls: 'medium' };
  return { text: '告急', cls: 'low' };
}

function renderQuotaWindow(prefix, win, isHero) {
  const remainEl = $(`${prefix}Remain`);
  const usedEl = $(`${prefix}Used`);
  const barEl = $(`${prefix}Bar`);
  const badgeEl = $(`${prefix}Badge`);
  const resetEl = $(`${prefix}Reset`);
  const clockEl = $(`${prefix}ResetClock`);

  if (!win || win.remainingPercent == null) {
    remainEl.textContent = '--%';
    usedEl.textContent = '暂无记录';
    barEl.style.width = '0%';
    barEl.className = isHero ? 'progress-fill' : 'progress-fill jade';
    badgeEl.textContent = '未采集';
    badgeEl.className = 'health-badge';
    resetEl.textContent = '运行一次 Codex 后自动记录';
    clockEl.textContent = '--';
    return;
  }

  const expired = Boolean(win.expired) || (win.resetsAt && win.resetsAt * 1000 <= Date.now());
  const remain = expired ? 100 : Number(win.remainingPercent);
  const used = expired ? 0 : Number(win.usedPercent);

  remainEl.textContent = `${remain.toFixed(1).replace(/\.0$/, '')}%`;
  usedEl.textContent = expired ? '旧周期已结束' : `已用 ${used.toFixed(1).replace(/\.0$/, '')}%`;
  barEl.style.width = `${Math.max(0, Math.min(100, remain))}%`;

  const h = healthInfo(remain, expired);
  badgeEl.textContent = h.text;
  badgeEl.className = `health-badge ${h.cls}`.trim();

  if (isHero) {
    barEl.className = 'progress-fill';
  } else {
    barEl.className = `progress-fill ${remain >= 50 ? 'jade' : remain >= 20 ? 'amber' : 'rose'}`;
  }

  resetEl.textContent = expired ? '已到期重置（待下次调用同步）' : formatCountdown(win.resetsAt);
  clockEl.textContent = formatClock(win.resetsAt);
}

function formatQuotaWindowTitle(win, fallback) {
  const mins = Number(win?.windowMinutes);
  if (!Number.isFinite(mins) || mins <= 0) return fallback;
  const rounded = Math.round(mins);
  if (rounded === 10080) return '一周（7 天）余额';
  if (rounded === 300) return '5 小时窗口余额';
  if (rounded % 1440 === 0) return `${rounded / 1440} 天窗口余额`;
  if (rounded % 60 === 0) return `${rounded / 60} 小时窗口余额`;
  return `${rounded} 分钟窗口余额`;
}

function renderQuotaSection(quota) {
  const hasFiveHour = Boolean(quota?.fiveHour && quota.fiveHour.remainingPercent != null);
  const hasWeekly = Boolean(quota?.weekly && quota.weekly.remainingPercent != null);
  const weeklyOnly = !hasFiveHour && hasWeekly;
  const fiveHourOnly = hasFiveHour && !hasWeekly;
  const singleWindow = weeklyOnly || fiveHourOnly;

  $('quotaGrid').classList.toggle('single-window', singleWindow);
  $('fiveHourCard').hidden = weeklyOnly;
  $('weeklyCard').hidden = fiveHourOnly;
  $('fiveHourCard').classList.toggle('hero-plum', !weeklyOnly);
  $('weeklyCard').classList.toggle('hero-plum', weeklyOnly);
  $('fiveHourTitle').textContent = formatQuotaWindowTitle(quota?.fiveHour, '5 小时窗口余额');
  $('weeklyTitle').textContent = formatQuotaWindowTitle(quota?.weekly, '一周（7 天）余额');

  renderQuotaWindow('fiveHour', quota?.fiveHour, !weeklyOnly);
  renderQuotaWindow('weekly', quota?.weekly, weeklyOnly);
}

function defaultBannerPosition() {
  return bannerDataUrl ? CUSTOM_BANNER_POSITION : DEFAULT_BANNER_POSITION;
}

function updateBannerControls() {
  const changingImage = replacingBanner || savingBannerPosition || bannerDrag !== null;
  const adjustingDisabled = replacingBanner || bannerDrag !== null || !bannerImg.getAttribute('src');
  $('btnUploadBanner').disabled = changingImage;
  $('btnResetBanner').disabled = changingImage;
  $('btnResetBannerPos').disabled = adjustingDisabled;
  $('btnBannerZoomOut').disabled = adjustingDisabled || bannerPosition.scale <= 1;
  $('btnBannerZoomIn').disabled = adjustingDisabled || bannerPosition.scale >= MAX_BANNER_SCALE;
}

function applyBannerPosition(position) {
  bannerPosition = position;
  const { x, y, scale } = position;
  const origin = `${x}% ${y}%`;
  bannerImg.style.objectPosition = origin;
  bannerImg.style.transformOrigin = origin;
  bannerImg.style.transform = scale > 1 ? `scale(${scale})` : '';
  updateBannerControls();
}

function renderBanner(dataUrl, position) {
  bannerDataUrl = dataUrl || null;
  const src = bannerDataUrl || DEFAULT_BANNER_SRC;
  if (!src) bannerImg.removeAttribute('src');
  else if (bannerImg.getAttribute('src') !== src) bannerImg.src = src;
  $('btnResetBanner').hidden = !bannerDataUrl;
  savedBannerPosition = position || defaultBannerPosition();
  applyBannerPosition(savedBannerPosition);
}

function roundBannerValue(value) {
  return Math.round(value * 100) / 100;
}

function sameBannerPosition(a, b) {
  return a.x === b.x && a.y === b.y && a.scale === b.scale;
}

function resetBannerHint() {
  clearTimeout(bannerHintTimer);
  bannerDragHint.textContent = DEFAULT_BANNER_HINT;
  bannerDragHint.classList.remove('is-live');
}

function showBannerPosition() {
  const { x, y, scale } = bannerPosition;
  clearTimeout(bannerHintTimer);
  bannerDragHint.textContent = `位置 ${roundBannerValue(x)}% · ${roundBannerValue(y)}% · ${scale.toFixed(2)}×`;
  bannerDragHint.classList.add('is-live');
  if (!bannerDrag) bannerHintTimer = setTimeout(resetBannerHint, 1300);
}

async function saveBannerComposition() {
  if (savingBannerPosition || sameBannerPosition(bannerPosition, savedBannerPosition)) return;
  savingBannerPosition = true;
  updateBannerControls();
  try {
    // Save one edit at a time so rapid zoom clicks cannot overwrite newer changes.
    while (!sameBannerPosition(bannerPosition, savedBannerPosition)) {
      const position = bannerPosition;
      const result = await callTool('desk_set_banner', { position });
      savedBannerPosition = result.bannerPosition;
      if (bannerPosition === position) renderBanner(result.bannerDataUrl, savedBannerPosition);
    }
    showToast('横幅构图已保存');
  } catch (err) {
    applyBannerPosition(savedBannerPosition);
    resetBannerHint();
    showToast(`横幅构图保存失败：${err.message}`);
  } finally {
    savingBannerPosition = false;
    updateBannerControls();
  }
}

function setBannerComposition(position) {
  applyBannerPosition(position);
  showBannerPosition();
  void saveBannerComposition();
}

function startBannerDrag(event) {
  if (event.button !== 0 || bannerDrag || replacingBanner || savingBannerPosition ||
      event.target.closest('.hero-art-actions') || !bannerImg.naturalWidth) return;

  const { width, height } = bannerWrap.getBoundingClientRect();
  const { naturalWidth, naturalHeight } = bannerImg;
  const imageScale = Math.max(width / naturalWidth, height / naturalHeight) * bannerPosition.scale;
  const overflowX = naturalWidth * imageScale - width;
  const overflowY = naturalHeight * imageScale - height;
  bannerWrap.setPointerCapture(event.pointerId);
  bannerDrag = {
    pointerId: event.pointerId,
    clientX: event.clientX,
    clientY: event.clientY,
    // At 1× a covered axis may have no visible overflow until the user zooms in.
    spanX: overflowX > 1 ? overflowX : width,
    spanY: overflowY > 1 ? overflowY : height,
    startPosition: bannerPosition,
  };
  bannerWrap.classList.add('is-dragging');
  updateBannerControls();
  showBannerPosition();
}

function moveBannerDrag(event) {
  if (bannerDrag?.pointerId !== event.pointerId) return;
  const dx = event.clientX - bannerDrag.clientX;
  const dy = event.clientY - bannerDrag.clientY;
  if (!dx && !dy) return;
  const { x, y, scale } = bannerPosition;
  bannerDrag.clientX = event.clientX;
  bannerDrag.clientY = event.clientY;
  const shift = (percent, delta, span) => Math.max(0, Math.min(100, percent - delta / span * 100));
  applyBannerPosition({ x: shift(x, dx, bannerDrag.spanX), y: shift(y, dy, bannerDrag.spanY), scale });
  showBannerPosition();
}

function endBannerDrag(event) {
  if (bannerDrag?.pointerId !== event.pointerId) return;
  const completed = event.type === 'pointerup';
  if (completed) moveBannerDrag(event);
  const { startPosition } = bannerDrag;
  const { x, y, scale } = bannerPosition;
  const position = { x: roundBannerValue(x), y: roundBannerValue(y), scale };
  bannerDrag = null;
  bannerWrap.classList.remove('is-dragging');
  if (completed && !sameBannerPosition(position, startPosition)) {
    setBannerComposition(position);
  } else {
    applyBannerPosition(startPosition);
    resetBannerHint();
  }
}

function getSelectedModelObj() {
  if (!state?.models?.length) return null;
  return state.models.find((m) => m.slug === state.settings.model) || state.models[0];
}

function renderEfforts() {
  const bar = $('effortBar');
  const descEl = $('effortDesc');
  const defaultHint = $('effortDefaultHint');
  const modelObj = getSelectedModelObj();

  const efforts = modelObj?.efforts?.length
    ? modelObj.efforts
    : ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((effort) => ({ effort, description: '' }));

  const currentEffort = state?.settings?.reasoningEffort || 'high';
  defaultHint.textContent = modelObj?.defaultEffort ? `模型默认：${modelObj.defaultEffort}` : '';

  bar.innerHTML = '';
  let activeInfo = null;
  for (const item of efforts) {
    const key = item.effort;
    const meta = EFFORT_LABELS[key] || { zh: key, desc: item.description || '' };
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `effort-pill${key === currentEffort ? ' active' : ''}`;
    btn.innerHTML = `${key}<span style="display:block;font-size:10px;font-weight:500;opacity:0.82;margin-top:1px;">${meta.zh}</span>`;
    btn.addEventListener('click', () => updateSettings({ reasoningEffort: key }, `推理强度已设为 ${key}`));
    bar.appendChild(btn);
    if (key === currentEffort) {
      activeInfo = { key, meta, rawDesc: item.description };
    }
  }

  if (activeInfo) {
    const en = activeInfo.rawDesc ? `（${activeInfo.rawDesc}）` : '';
    descEl.textContent = `${activeInfo.key} · ${activeInfo.meta.zh}：${activeInfo.meta.desc}${en}`;
  } else {
    descEl.textContent = `当前推理强度：${currentEffort}`;
  }
}

function renderFastSpeed(settings) {
  const active = settings.fastMode === true;
  $('fastSpeedToggle').setAttribute('aria-checked', String(active));
  $('fastSpeedToggle').disabled = busy;
  $('fastSpeedTrack').classList.toggle('on', active);
  $('fastSpeedBadge').classList.toggle('active', active);
  $('fastSpeedBadge').textContent = active ? '⚡ 已开启 · 用量更多' : '标准速度';

  const model = state.models?.find(({ slug }) => slug === settings.model);
  const speed = model?.fastTierDescription?.match(/(\d+(?:\.\d+)?)\s*[x×]/i)?.[1];
  $('fastSpeedDesc').textContent = model?.supportsFast
    ? `当前模型支持${speed ? ` ${speed}× 速度` : '极速推理'}（service_tier=priority），响应更快但消耗更多额度`
    : '当前模型未声明支持极速推理，将回退到标准速度。';
}

const agentTabs = [$('codexTab'), $('dshTab')];
const dshModeButtons = document.querySelectorAll('[data-dsh-mode]');
const dshEffortBar = $('dshEffortBar');
const dshControls = [
  $('dshToggle'), $('dshProviderSelect'), $('dshModelSelect'),
  $('dshTimeoutSelect'), $('dshMaxTotalTimeoutSelect'), $('dshMaxThinkingSelect'),
  $('btnRefreshDsh'), ...dshModeButtons,
];

function selectAgentTab(selectedTab) {
  for (const tab of agentTabs) {
    const selected = tab === selectedTab;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
  }
}

function renderAgentStatus(dot, enabled) {
  dot.classList.toggle('off', !enabled);
  const tab = dot.parentElement;
  tab.setAttribute('aria-label', `${tab.textContent.trim()}，${enabled ? '已开启' : '已停用'}`);
}

function renderDshModels(models, selected) {
  const select = $('dshModelSelect');
  select.replaceChildren(...models.map(({ id, name }) => new Option(name === id ? id : `${name} (${id})`, id)));
  if (selected && !models.some(({ id }) => id === selected)) {
    select.prepend(new Option(selected, selected));
  }
  select.value = selected;
}

function dshEffortOptions(providerObj, modelId) {
  return providerObj?.models?.find(({ id }) => id === modelId)?.efforts ?? DSH_STANDARD_EFFORTS;
}

function renderDshEffort(providerObj, modelId, currentEffort) {
  const efforts = dshEffortOptions(providerObj, modelId);
  const official = providerObj?.id === 'deepseek-official' || providerObj?.id === 'deepseek-account';
  const selectedEffort = official && !efforts.includes(currentEffort) ? 'off' : currentEffort;
  const description = DSH_EFFORT_DETAILS[selectedEffort] ?? DSH_EFFORT_DETAILS.off;
  $('dshEffortDesc').textContent = efforts.length ? description[2] : '当前模型不支持思考。';

  dshEffortBar.replaceChildren(...efforts.map((key) => {
    const button = document.createElement('button');
    const active = key === selectedEffort;
    button.type = 'button';
    button.className = `effort-pill${active ? ' active' : ''}`;
    button.setAttribute('aria-pressed', String(active));
    button.disabled = busy;
    const [name, detail] = DSH_EFFORT_DETAILS[key];
    const subtitle = document.createElement('span');
    subtitle.textContent = detail;
    button.append(name, subtitle);
    button.addEventListener('click', () =>
      updateSettings({ dsh: { reasoningEffort: key } }, `DSH 推理强度已设为 ${name}`));
    return button;
  }));
}

function dshEffortPatch(providerObj, modelId) {
  const efforts = dshEffortOptions(providerObj, modelId);
  return !efforts.includes(state.settings.dsh.reasoningEffort)
    ? { reasoningEffort: 'off' }
    : {};
}

function formatDshAmount(amount, currency, maximumFractionDigits = 2) {
  if (!Number.isFinite(amount)) return '—';
  const precision = { minimumFractionDigits: 2, maximumFractionDigits };
  if (/^[A-Z]{3}$/i.test(currency)) {
    return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...precision }).format(amount);
  }
  return `${currency} ${new Intl.NumberFormat('zh-CN', precision).format(amount)}`;
}

function renderTimeout(select, seconds) {
  const value = String(seconds);
  if (![...select.options].some((option) => option.value === value)) {
    select.add(new Option(`${value} 秒（自定义）`, value));
  }
  select.value = value;
}

function formatPricingCountdown(changeAt) {
  const minutes = Math.max(1, Math.ceil((changeAt - Date.now()) / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainder = minutes % 60;
  return [days && `${days} 天`, hours && `${hours} 小时`, remainder && `${remainder} 分`].filter(Boolean).join(' ');
}

function renderDshPricing(pricing) {
  const badge = $('dshPricingBadge');
  badge.hidden = !pricing;
  if (!pricing) {
    $('dshPricingDetail').textContent = '';
    return;
  }
  const changeAt = Date.parse(pricing.nextChangeAt);
  const crossed = changeAt <= Date.now();
  const peak = crossed ? pricing.nextTier === 'peak' : pricing.isPeak;
  badge.classList.toggle('peak', peak);
  badge.textContent = crossed ? `${pricing.nextLabel} · ${peak ? 2 : 1}×` : `${pricing.label} · ${pricing.multiplier}×`;

  const reason = pricing.reason === '空闲时段' ? '谷价时段（空闲）' : pricing.reason;
  const countdown = Number.isFinite(changeAt) ? ` · 约 ${formatPricingCountdown(changeAt)}后切${pricing.nextLabel}` : '';
  $('dshPricingDetail').textContent = crossed ? '正在更新下一次切换时间…' : reason + countdown;
}

async function tickDshPricing() {
  const usage = state?.dshUsage;
  const pricing = usage?.pricingTier;
  renderDshPricing(pricing);
  if (!pricing || busy || refreshingDshPricing) return;
  const crossed = Date.parse(pricing.nextChangeAt) <= Date.now();
  if (!crossed && dshPricingDay === beijingDay.format()) return;

  refreshingDshPricing = true;
  try {
    // Refresh the schedule and day-specific reason while retaining the displayed balance.
    const next = await callTool('desk_get_state');
    if (state.dshUsage === usage && next?.dshUsage?.pricingTier) {
      state.dshUsage = { ...usage, pricingTier: next.dshUsage.pricingTier };
      dshPricingDay = beijingDay.format(new Date(next.serverTime));
      renderDshPricing(state.dshUsage.pricingTier);
    }
  } catch {
    // Retry at the next countdown tick.
  } finally {
    refreshingDshPricing = false;
  }
}

function renderDshWarning(warning) {
  const notice = $('dshWarningNotice');
  notice.textContent = warning ?? '';
  notice.classList.toggle('show', Boolean(warning));
}

function renderDsh() {
  const { settings: { dsh }, dshCatalog, dshUsage } = state;
  if (!dsh) return;

  renderAgentStatus($('dshStatusDot'), dsh.enabled);
  $('dshToggle').setAttribute('aria-checked', String(dsh.enabled));
  $('dshToggleText').textContent = dsh.enabled ? 'DSH 子代理已开启' : 'DSH 子代理已停用';
  $('dshSwitchTrack').classList.toggle('on', dsh.enabled);
  $('dshDisabledNotice').classList.toggle('show', !dsh.enabled);

  const sources = { 'live-account': '实时账号', 'live-api': '实时 API' };
  $('dshSourceBadge').textContent = sources[dshUsage?.source] || '本地账本';
  $('dshUpdatedLabel').textContent = dshUsage?.updatedAt ? formatUpdatedAt(dshUsage.updatedAt) : '本地账本快照';
  renderDshWarning(dshUsage?.warning);
  renderDshPricing(dshUsage?.pricingTier);

  const currency = dshUsage?.currency || 'CNY';
  $('dshCurrency').textContent = currency;
  $('dshBalance').textContent = formatDshAmount(dshUsage?.balance, currency);
  const breakdown = $('dshBalanceBreakdown');
  const { rechargeBalance, bonusBalance } = dshUsage ?? {};
  breakdown.hidden = !Number.isFinite(rechargeBalance) || !Number.isFinite(bonusBalance);
  breakdown.textContent = breakdown.hidden ? '' :
    `充值 ${formatDshAmount(rechargeBalance, currency)} · 赠金 ${formatDshAmount(bonusBalance, currency)}`;
  $('dshTodayUsage').textContent = formatDshAmount(dshUsage?.todayUsage, dshUsage?.ledgerCurrency || currency, 4);
  $('dshLedgerDate').textContent = dshUsage?.date ? `账本日期 ${dshUsage.date}` : '账本日期未记录';
  const recentModels = dshUsage?.recentModels || [];
  $('dshRecentModels').replaceChildren(...recentModels.map((model) => {
    const pill = document.createElement('span');
    pill.className = 'meta-pill';
    pill.textContent = model;
    return pill;
  }));
  if (!recentModels.length) $('dshRecentModels').textContent = '暂无近期调用记录';

  const providers = dshCatalog?.providers || [];
  const providerSelect = $('dshProviderSelect');
  const providerOptions = providers.filter(({ models, id }) => models.length || id === dsh.provider);
  providerSelect.replaceChildren(...providerOptions.map(({ id, displayName }) => new Option(displayName || id, id)));
  const currentProvider = providerOptions.find(({ id }) => id === dsh.provider);
  if (!currentProvider) providerSelect.prepend(new Option(dsh.provider, dsh.provider));
  providerSelect.value = dsh.provider;
  renderDshModels(currentProvider?.models || [], dsh.model);
  renderDshEffort(currentProvider || { id: dsh.provider }, dsh.model, dsh.reasoningEffort);

  const desktop = dshCatalog?.desktopDefault;
  const desktopProvider = providers.find(({ id }) => id === desktop?.provider);
  $('dshDesktopHint').textContent = desktop
    ? `桌面版 dsh 默认 · ${desktopProvider?.displayName || desktop.provider} / ${desktop.model}`
    : '未读取到桌面版 dsh 的默认渠道与模型';

  renderTimeout($('dshTimeoutSelect'), dsh.timeoutSec);
  renderTimeout($('dshMaxTotalTimeoutSelect'), dsh.maxTotalTimeoutSec ?? 1800);
  renderTimeout($('dshMaxThinkingSelect'), dsh.maxThinkingSec ?? 60);
  for (const button of dshModeButtons) {
    const active = button.dataset.dshMode === dsh.mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  for (const control of dshControls) control.disabled = busy;
}

function render(nextState, keepDshUsage = false) {
  if (!nextState?.settings) return;
  const usage = state?.dshUsage;
  if (keepDshUsage && (usage?.updatedAt || usage?.warning) && nextState.dshUsage) {
    const { pricingTier } = nextState.dshUsage;
    nextState = { ...nextState, dshUsage: { ...usage, pricingTier } };
  }
  state = nextState;
  dshPricingDay = beijingDay.format(new Date(state.serverTime));

  const { settings, globalConfig, models, quota, codexHome, availability } = state;
  const codexMissing = availability?.codex?.installed === false;
  const dshMissing = availability?.dsh?.installed === false;
  $('codexMissingNotice').classList.toggle('show', codexMissing);
  $('dshMissingNotice').classList.toggle('show', dshMissing);
  if (!userPickedAgentTab && codexMissing && availability?.dsh?.installed === true) {
    selectAgentTab($('dshTab'));
  }

  // Master switch
  const enabled = Boolean(settings.enabled);
  $('masterSwitchTrack').classList.toggle('on', enabled);
  $('masterToggleText').textContent = enabled ? '已开启' : '已停用';
  renderAgentStatus($('statusDot'), enabled);
  $('disabledNotice').classList.toggle('show', !enabled);

  // Plan & source
  const planBadge = $('planBadge');
  if (quota?.planType) {
    planBadge.textContent = quota.planType;
    planBadge.style.display = 'inline-flex';
  } else {
    planBadge.style.display = 'none';
  }
  $('sourceBadge').textContent = quota?.source === 'live-rpc' ? '实时 RPC' : '本地会话';
  $('updatedLabel').textContent = formatUpdatedAt(quota?.updatedAt);

  // Warning
  const warnBox = $('warningNotice');
  if (quota?.warning) {
    $('warningText').textContent = quota.warning;
    warnBox.classList.add('show');
  } else {
    warnBox.classList.remove('show');
  }

  // Banner
  if (!bannerDrag && !savingBannerPosition && !replacingBanner) {
    renderBanner(state.bannerDataUrl, state.bannerPosition);
  }

  // Quotas
  renderQuotaSection(quota);

  // Models select
  const select = $('modelSelect');
  const list = Array.isArray(models) && models.length ? models : [{ slug: settings.model, displayName: settings.model }];
  $('modelCountHint').textContent = `共 ${list.length} 个可用模型`;
  select.innerHTML = '';
  let foundModel = false;
  for (const m of list) {
    const opt = document.createElement('option');
    opt.value = m.slug;
    opt.textContent = m.displayName && m.displayName !== m.slug ? `${m.displayName} (${m.slug})` : m.slug;
    if (m.slug === settings.model) {
      opt.selected = true;
      foundModel = true;
    }
    select.appendChild(opt);
  }
  if (!foundModel && settings.model) {
    const opt = document.createElement('option');
    opt.value = settings.model;
    opt.textContent = settings.model;
    opt.selected = true;
    select.prepend(opt);
  }

  // Timeout selects
  renderTimeout($('timeoutSelect'), settings.timeoutSec || 300);
  renderTimeout($('maxTotalTimeoutSelect'), settings.maxTotalTimeoutSec ?? 1800);

  // Efforts
  renderEfforts();
  renderFastSpeed(settings);

  // Fast CLI mode (disable heavy node_repl)
  const fastCli = settings.disableNodeRepl !== false;
  $('fastCliTrack').classList.toggle('on', fastCli);
  $('fastCliBadge').textContent = fastCli ? '已开启' : '已关闭';
  $('fastCliBadge').style.color = fastCli ? 'var(--jade-600)' : 'var(--text-secondary)';
  $('fastCliBadge').style.background = fastCli ? 'var(--jade-100)' : 'var(--bg-card-soft)';

  // Global config sync status
  const inSync = Boolean(globalConfig?.inSync);
  $('syncStatusBadge').textContent = inSync ? '与全局一致' : '独立于全局';
  $('syncStatusBadge').style.color = inSync ? 'var(--jade-600)' : 'var(--plum-700)';
  $('syncStatusBadge').style.background = inSync ? 'var(--jade-100)' : 'var(--plum-100)';
  $('scopePill').textContent = inSync ? 'Antigravity 与全局已对齐' : '仅作用于 Antigravity 调用';

  if (globalConfig?.exists) {
    $('globalConfigSummary').textContent =
      `全局 ${globalConfig.path}：${globalConfig.model || '未指定'} · ${globalConfig.reasoningEffort || '未指定'}` +
      (globalConfig.serviceTier !== null ? ` · ${globalConfig.fastMode ? '⚡ 极速' : '标准速度'}` : '');
  } else {
    $('globalConfigSummary').textContent = `未找到全局 config.toml（${globalConfig?.path || '~/.codex/config.toml'}）`;
  }

  $('codexHomeLabel').textContent = `Codex 目录：${codexHome || '~/.codex'} · 默认纯本地读取（零轮询）`;
  renderDsh();
}

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const msg = res.content?.map((c) => c.text).join(' ') || '操作失败';
    throw new Error(msg);
  }
  return res?.structuredContent;
}

function setBusy(nextBusy) {
  busy = nextBusy;
  for (const control of dshControls) control.disabled = busy || !state?.settings?.dsh;
  for (const button of dshEffortBar.querySelectorAll('button')) button.disabled = busy;
  $('btnReloadLocal').disabled = busy;
  $('fastSpeedToggle').disabled = busy || !state;
  $('modelSelect').disabled = busy || !state;
}

async function updateSettings(patch, toastMsg = '设置已保存') {
  if (busy) return;
  try {
    setBusy(true);
    const next = await callTool('desk_update_settings', patch);
    if (next) render(next, true);
    showToast(toastMsg);
  } catch (err) {
    if (patch.dsh) renderDsh();
    if (patch.model) $('modelSelect').value = state.settings.model;
    showToast(`保存失败：${err.message}`);
  } finally {
    setBusy(false);
  }
}

async function refreshState({ refreshQuota = false, refreshDshBalance = false } = {}) {
  if (busy) return;
  const btn = $('btnRefreshLive');
  const icon = $(refreshDshBalance ? 'dshRefreshIcon' : 'refreshIcon');
  try {
    setBusy(true);
    btn.disabled = true;
    if (refreshQuota || refreshDshBalance) icon.classList.add('spin');
    const next = await callTool('desk_get_state', refreshDshBalance ? { refreshDshBalance } : { refreshQuota });
    if (next) render(next, refreshQuota);
    if (!next?.dshUsage?.warning || !refreshDshBalance) {
      showToast(refreshDshBalance ? 'DSH 余额已刷新' : refreshQuota ? '已完成余额刷新' : '已重新扫描本地记录');
    }
  } catch (err) {
    if (refreshDshBalance) renderDshWarning('暂时无法刷新 DeepSeek 余额，请稍后再试。');
    else showToast(`刷新失败：${err.message}`);
  } finally {
    setBusy(false);
    btn.disabled = false;
    icon.classList.remove('spin');
  }
}

async function compressBannerImage(file) {
  const source = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
  const img = new Image();
  img.src = source;
  try {
    await img.decode();
  } catch {
    throw new Error('无法解析该图片格式');
  }

  const { naturalWidth: width, naturalHeight: height } = img;
  const maxEdge = 1600;
  const preserveFormat = /^data:image\/(png|gif|webp);base64,/.test(source);
  if (preserveFormat && Math.max(width, height) <= maxEdge && file.size <= 2.5 * 1024 * 1024) {
    return source;
  }

  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  if (preserveFormat) {
    const webp = canvas.toDataURL('image/webp', 0.86);
    if (webp.startsWith('data:image/webp;')) return webp;
  }
  return canvas.toDataURL('image/jpeg', 0.86);
}

async function changeBannerImage(file) {
  if (replacingBanner || savingBannerPosition || bannerDrag) return;
  replacingBanner = true;
  updateBannerControls();
  try {
    const dataUrl = file ? await compressBannerImage(file) : null;
    const result = await callTool('desk_set_banner', { dataUrl });
    renderBanner(result.bannerDataUrl, result.bannerPosition);
    resetBannerHint();
    showToast(file ? '顶部横幅已更新' : '已恢复默认横幅');
  } catch (err) {
    showToast(`横幅保存失败：${err.message}`);
  } finally {
    replacingBanner = false;
    updateBannerControls();
  }
}

function zoomBanner(step) {
  const scale = roundBannerValue(Math.max(1, Math.min(MAX_BANNER_SCALE, bannerPosition.scale + step)));
  setBannerComposition({ ...bannerPosition, scale });
}

function resetBannerComposition() {
  if (!bannerDrag && !replacingBanner && bannerImg.getAttribute('src')) {
    setBannerComposition(defaultBannerPosition());
  }
}

function setTheme(name = 'fuling') {
  document.documentElement.dataset.theme = name;
  document.documentElement.style.colorScheme = name === 'ink' ? 'dark' : 'light';
  document.querySelectorAll('.theme-pill').forEach((btn) => {
    const active = btn.dataset.themeChoice === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function syncHostTheme(ctx) {
  if (ctx?.theme && !userPickedTheme) setTheme(ctx.theme === 'dark' ? 'ink' : 'fuling');
}

// Event bindings
agentTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => {
    userPickedAgentTab = true;
    selectAgentTab(tab);
  });
  tab.addEventListener('keydown', (event) => {
    let target;
    if (event.key === 'Home') target = agentTabs[0];
    else if (event.key === 'End') target = agentTabs.at(-1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') target = agentTabs[1 - index];
    else return;
    event.preventDefault();
    userPickedAgentTab = true;
    selectAgentTab(target);
    target.focus();
  });
});

$('dshToggle').addEventListener('click', () => {
  const enabled = !state.settings.dsh.enabled;
  updateSettings({ dsh: { enabled } }, enabled ? 'DSH 子代理已开启' : 'DSH 子代理已停用');
});

$('dshProviderSelect').addEventListener('change', ({ target }) => {
  const provider = target.value;
  const entry = state.dshCatalog?.providers.find(({ id }) => id === provider);
  if (!entry?.models.length) return;
  const currentModel = state.settings.dsh.model;
  const model = entry.models.find(({ id }) => id === currentModel)?.id || entry.models[0].id;
  renderDshModels(entry.models, model);
  updateSettings({ dsh: { provider, model, ...dshEffortPatch(entry, model) } },
    `已切换至 ${entry.displayName || provider} · ${model}`);
});

$('dshModelSelect').addEventListener('change', ({ target }) => {
  const model = target.value;
  const provider = state.settings.dsh.provider;
  const entry = state.dshCatalog?.providers.find(({ id }) => id === provider);
  updateSettings({ dsh: { model, ...dshEffortPatch(entry || { id: provider }, model) } }, `DSH 模型已设为 ${model}`);
});

$('dshTimeoutSelect').addEventListener('change', ({ target }) => {
  const timeoutSec = Number(target.value);
  updateSettings({ dsh: { timeoutSec } }, `DSH 无输出静默超时已设为 ${timeoutSec} 秒`);
});

$('dshMaxTotalTimeoutSelect').addEventListener('change', ({ target }) => {
  const maxTotalTimeoutSec = Number(target.value);
  updateSettings({ dsh: { maxTotalTimeoutSec } }, 'DSH 总时长兜底已保存');
});

$('dshMaxThinkingSelect').addEventListener('change', ({ target }) => {
  const maxThinkingSec = Number(target.value);
  updateSettings({ dsh: { maxThinkingSec } }, maxThinkingSec === 0
    ? 'DSH 思考超时熔断已关闭'
    : `DSH 思考超时熔断已设为 ${maxThinkingSec} 秒`);
});

for (const button of dshModeButtons) {
  button.addEventListener('click', () => {
    const mode = button.dataset.dshMode;
    if (mode !== state.settings.dsh.mode) {
      updateSettings({ dsh: { mode } }, `DSH 权限模式已设为 ${mode}`);
    }
  });
}

$('masterToggle').addEventListener('click', () => {
  if (!state) return;
  const nextEnabled = !state.settings.enabled;
  updateSettings({ enabled: nextEnabled }, nextEnabled ? 'Codex 插件已开启' : 'Codex 插件已停用');
});

$('fastCliToggle').addEventListener('click', () => {
  if (!state) return;
  const nextFast = !(state.settings.disableNodeRepl !== false);
  updateSettings(
    { disableNodeRepl: nextFast },
    nextFast ? '已开启极速编码模式（禁用 node_repl）' : '已恢复默认 node_repl 加载',
  );
});

$('fastSpeedToggle').addEventListener('click', () => {
  if (!state) return;
  const fastMode = !state.settings.fastMode;
  updateSettings({ fastMode }, fastMode ? '已开启极速推理模式' : '已恢复标准速度');
});

$('modelSelect').addEventListener('change', (e) => {
  const slug = e.target.value;
  const targetModel = state?.models?.find((m) => m.slug === slug);
  const currentEffort = state?.settings?.reasoningEffort;
  const supported = (targetModel?.efforts || []).map((x) => x.effort);
  const patch = { model: slug };
  if (supported.length && !supported.includes(currentEffort)) {
    patch.reasoningEffort = targetModel.defaultEffort || supported[0];
  }
  updateSettings(patch, `已切换模型：${slug}`);
});

$('timeoutSelect').addEventListener('change', ({ target }) => {
  const timeoutSec = Number(target.value);
  updateSettings({ timeoutSec }, `无输出静默超时已设为 ${timeoutSec} 秒`);
});

$('maxTotalTimeoutSelect').addEventListener('change', ({ target }) => {
  const maxTotalTimeoutSec = Number(target.value);
  updateSettings({ maxTotalTimeoutSec }, '总时长兜底已保存');
});

$('btnRefreshLive').addEventListener('click', () => refreshState({ refreshQuota: true }));
$('btnRefreshDsh').addEventListener('click', () => refreshState({ refreshDshBalance: true }));
$('btnReloadLocal').addEventListener('click', () => refreshState());

$('btnSyncGlobal').addEventListener('click', async () => {
  if (busy) return;
  const btn = $('btnSyncGlobal');
  try {
    setBusy(true);
    btn.disabled = true;
    const next = await callTool('desk_sync_global_config', {});
    if (next) render(next, true);
    showToast('已备份并同步到全局 config.toml');
  } catch (err) {
    showToast(`同步失败：${err.message}`);
  } finally {
    setBusy(false);
    btn.disabled = false;
  }
});

$('btnUploadBanner').addEventListener('click', () => $('bannerFileInput').click());
$('bannerFileInput').addEventListener('change', ({ target }) => {
  const file = target.files?.[0];
  target.value = '';
  if (file) void changeBannerImage(file);
});
$('btnResetBanner').addEventListener('click', () => changeBannerImage(null));
$('btnResetBannerPos').addEventListener('click', resetBannerComposition);
$('btnBannerZoomOut').addEventListener('click', () => zoomBanner(-BANNER_ZOOM_STEP));
$('btnBannerZoomIn').addEventListener('click', () => zoomBanner(BANNER_ZOOM_STEP));
bannerWrap.addEventListener('pointerdown', startBannerDrag);
bannerWrap.addEventListener('pointermove', moveBannerDrag);
bannerWrap.addEventListener('pointerup', endBannerDrag);
bannerWrap.addEventListener('pointercancel', endBannerDrag);
bannerWrap.addEventListener('lostpointercapture', endBannerDrag);
bannerWrap.addEventListener('dblclick', (event) => {
  if (!event.target.closest('.hero-art-actions')) resetBannerComposition();
});

document.querySelectorAll('.theme-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    userPickedTheme = true;
    setTheme(btn.dataset.themeChoice);
  });
});

// MCP Apps lifecycle
app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    render(result.structuredContent);
  }
};

app.onhostcontextchanged = syncHostTheme;

async function init() {
  setTheme();
  renderBanner(null);
  try {
    await app.connect();
    syncHostTheme(app.getHostContext());
    // Always fetch latest state on open (covers sidebar/global empty-arg entrypoints)
    const fresh = await callTool('desk_get_state', { refreshQuota: false });
    if (fresh) render(fresh, true);
  } catch (err) {
    // Allow standalone preview testing when opened outside MCP host
    $('updatedLabel').textContent = `连接等待中：${err.message}`;
  }

  countdownTimer = setInterval(() => {
    if (state?.quota) {
      renderQuotaSection(state.quota);
    }
    void tickDshPricing();
  }, 30000);
}

init();
