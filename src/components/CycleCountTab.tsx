import React, { useEffect, useMemo, useState } from 'react';
import {
  AbcClass,
  CycleCountTask,
  PalletRecord,
  WarehouseLayout,
  WarehouseZoneId,
} from '../types/warehouse';
import {
  DEFAULT_PARAMS,
  WAREHOUSE_ZONES,
  computeAbcClassification,
  computeLayout,
  locLabel,
  nowLocalISO,
  palletStatus,
  resolveSlotAssignments,
  slotIndexToRCL,
} from '../utils/warehouseMath';
import {
  AlertTriangle,
  ClipboardCheck,
  Lock,
  MapPin,
  RotateCcw,
} from 'lucide-react';

interface CycleCountTabProps {
  zoneId: WarehouseZoneId;
  pallets: PalletRecord[];
  cycleCounts: CycleCountTask[];
  onAddCycleCountBatch: (tasks: CycleCountTask[]) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  onLocateIn3D: (palletId: string) => void;
  layout?: WarehouseLayout;
  slotAssignments?: Map<string, number>;
}

interface CountSessionSummary {
  sessionId: string;
  countMode: 'cycle' | 'full';
  createdAt: string;
  auditor: string;
  abcClasses: AbcClass[];
  total: number;
  done: number;
  matchCount: number;
  varianceCount: number;
  pendingCount: number;
  pct: number;
}

const ABC_BADGE_STYLE: Record<AbcClass, string> = {
  A: 'bg-[#ffedd5] text-[#c2410c]',
  B: 'bg-[#e0f2fe] text-[#075985]',
  C: 'bg-[#f1f5f9] text-[#475569]',
};

const ABC_CADENCE_LABEL: Record<AbcClass, string> = {
  A: '1 lần / tháng',
  B: '1 lần / quý',
  C: '1 lần / 6 tháng',
};

const ABC_ORDER: Record<AbcClass, number> = { A: 0, B: 1, C: 2 };

export const CycleCountTab: React.FC<CycleCountTabProps> = ({
  zoneId,
  pallets,
  cycleCounts,
  onAddCycleCountBatch,
  onUpdateCycleCount,
  onLocateIn3D,
  layout,
  slotAssignments,
}) => {
  const zoneMeta = WAREHOUSE_ZONES[zoneId];
  const [countMode, setCountMode] = useState<'cycle' | 'full'>('cycle');
  const [selectedAbcGroups, setSelectedAbcGroups] = useState<AbcClass[]>(['A']);
  const [ccAuditor, setCcAuditor] = useState('Phạm Văn Minh');
  const [skipUnfinishedPallets, setSkipUnfinishedPallets] = useState(true);
  const [ccCountInputs, setCcCountInputs] = useState<Record<string, string>>({});

  const [filterSession, setFilterSession] = useState<string>('all');
  const [filterAbc, setFilterAbc] = useState<'all' | AbcClass>('all');
  const [filterStatus, setFilterStatus] = useState<
    'all' | CycleCountTask['status']
  >('all');

  useEffect(() => {
    setFilterSession('all');
    setFilterAbc('all');
    setFilterStatus('all');
  }, [zoneId]);

  const effLayout = useMemo(
    () => layout ?? computeLayout(DEFAULT_PARAMS),
    [layout]
  );
  const effSlotAssignments = useMemo(
    () => slotAssignments ?? resolveSlotAssignments(pallets, effLayout.total),
    [slotAssignments, pallets, effLayout.total]
  );

  const abcResult = useMemo(() => computeAbcClassification(pallets), [pallets]);

  const inStockPallets = useMemo(
    () =>
      pallets.filter(
        (p) => !palletStatus(p).out && !p.staged && p.putAwayVerified !== false
      ),
    [pallets]
  );

  const unfinishedPalletIds = useMemo(() => {
    const ids = new Set<string>();
    for (const cc of cycleCounts) {
      if (cc.status === 'pending' || cc.status === 'variance_pending') {
        ids.add(cc.palletId);
      }
    }
    return ids;
  }, [cycleCounts]);

  const sessions = useMemo<CountSessionSummary[]>(() => {
    const map = new Map<string, CountSessionSummary>();
    for (const cc of cycleCounts) {
      const sid = cc.sessionId || 'cc_lacuu';
      const mode: 'cycle' | 'full' = cc.countMode === 'full' ? 'full' : 'cycle';
      const cls: AbcClass = cc.abcClass || 'C';
      let item = map.get(sid);
      if (!item) {
        item = {
          sessionId: sid,
          countMode: mode,
          createdAt: cc.createdAt,
          auditor: cc.auditor,
          abcClasses: [cls],
          total: 0,
          done: 0,
          matchCount: 0,
          varianceCount: 0,
          pendingCount: 0,
          pct: 0,
        };
        map.set(sid, item);
      } else {
        if (!item.abcClasses.includes(cls)) {
          item.abcClasses.push(cls);
        }
        if (cc.createdAt > item.createdAt) {
          item.createdAt = cc.createdAt;
        }
      }
      item.total += 1;
      if (cc.status === 'pending') {
        item.pendingCount += 1;
      } else if (cc.status === 'counted_match') {
        item.done += 1;
        item.matchCount += 1;
      } else if (cc.status === 'variance_pending') {
        item.varianceCount += 1;
      } else if (cc.status === 'approved') {
        item.done += 1;
        item.varianceCount += 1;
      }
    }
    const list = Array.from(map.values());
    list.forEach((s) => {
      s.abcClasses.sort((a, b) => ABC_ORDER[a] - ABC_ORDER[b]);
      s.pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
    });
    return list;
  }, [cycleCounts]);

  const hasIncompleteFullSession = useMemo(
    () =>
      sessions.some(
        (s) =>
          s.countMode === 'full' &&
          (s.pendingCount > 0 || s.done < s.total)
      ),
    [sessions]
  );

  const getPalletAbc = (p: PalletRecord): AbcClass =>
    abcResult.classMap.get(p.id) || p.abcClass || 'C';

  const getPalletLocationCode = (p: PalletRecord): string => {
    const sIdx = effSlotAssignments.get(p.id);
    if (typeof sIdx === 'number' && effLayout.total > 0) {
      const { row, col, lvl } = slotIndexToRCL(sIdx, effLayout);
      return locLabel(row, col, lvl, zoneId);
    }
    return 'Ngoài kệ';
  };

  const targetPallets = useMemo(() => {
    const groupSet = new Set(selectedAbcGroups);
    const base = inStockPallets.filter((p) => {
      if (skipUnfinishedPallets && unfinishedPalletIds.has(p.id)) {
        return false;
      }
      if (countMode === 'cycle') {
        return groupSet.has(getPalletAbc(p));
      }
      return true;
    });
    return base.slice().sort((a, b) => {
      const clsA = getPalletAbc(a);
      const clsB = getPalletAbc(b);
      if (ABC_ORDER[clsA] !== ABC_ORDER[clsB]) {
        return ABC_ORDER[clsA] - ABC_ORDER[clsB];
      }
      const locA = getPalletLocationCode(a);
      const locB = getPalletLocationCode(b);
      const locCmp = locA.localeCompare(locB, undefined, { numeric: true });
      if (locCmp !== 0) return locCmp;
      return a.code.localeCompare(b.code, undefined, { numeric: true });
    });
  }, [
    inStockPallets,
    skipUnfinishedPallets,
    unfinishedPalletIds,
    countMode,
    selectedAbcGroups,
    abcResult,
    effSlotAssignments,
    effLayout,
    zoneId,
  ]);

  const toggleAbcGroup = (cls: AbcClass) => {
    setSelectedAbcGroups((prev) =>
      prev.includes(cls) ? prev.filter((c) => c !== cls) : [...prev, cls]
    );
  };

  const handleCreateSession = () => {
    if (targetPallets.length === 0) return;
    if (countMode === 'full' && hasIncompleteFullSession) return;
    const nowTs = Date.now();
    const sessionId = `${countMode === 'cycle' ? 'ccy' : 'full'}_${nowTs}`;
    const createdAt = nowLocalISO().replace('T', ' ');
    const auditorName = ccAuditor.trim() || 'Nhân viên kiểm kê';

    const newTasks: CycleCountTask[] = targetPallets.map((p, idx) => {
      const cls = getPalletAbc(p);
      return {
        id: `cc_${nowTs}_${idx}`,
        createdAt,
        palletId: p.id,
        palletCode: p.code,
        lpnCode: p.lpnCode || p.code,
        lotNumber: p.lotNumber || '—',
        itemName: p.name,
        locationCode: getPalletLocationCode(p),
        bookQty: p.qty,
        countedQty: null,
        status: 'pending',
        auditor: auditorName,
        countMode,
        sessionId,
        abcClass: cls,
        note:
          countMode === 'full'
            ? 'Kiểm kê toàn bộ kho theo ABC (đếm mù)'
            : `Kiểm kê luân phiên nhóm ${cls} theo ABC (đếm mù)`,
      };
    });

    onAddCycleCountBatch(newTasks);
    setFilterSession(sessionId);
    setFilterAbc('all');
    setFilterStatus('all');
  };

  const handleSubmitBlindCount = (task: CycleCountTask) => {
    const raw = ccCountInputs[task.id];
    const val = parseFloat(raw);
    if (!Number.isFinite(val) || val < 0) return;
    const isMatch = val === task.bookQty;
    onUpdateCycleCount({
      ...task,
      countedQty: val,
      status: isMatch ? 'counted_match' : 'variance_pending',
    });
  };

  const pendingCount = useMemo(
    () => cycleCounts.filter((c) => c.status === 'pending').length,
    [cycleCounts]
  );
  const variancePendingCount = useMemo(
    () => cycleCounts.filter((c) => c.status === 'variance_pending').length,
    [cycleCounts]
  );

  const filteredTasks = useMemo(
    () =>
      cycleCounts.filter((cc) => {
        const sid = cc.sessionId || 'cc_lacuu';
        const cls = cc.abcClass || 'C';
        if (filterSession !== 'all' && sid !== filterSession) return false;
        if (filterAbc !== 'all' && cls !== filterAbc) return false;
        if (filterStatus !== 'all' && cc.status !== filterStatus) return false;
        return true;
      }),
    [cycleCounts, filterSession, filterAbc, filterStatus]
  );

  const isCreateDisabled =
    targetPallets.length === 0 ||
    (countMode === 'full' && hasIncompleteFullSession);

  return (
    <div className="max-w-[1440px] mx-auto px-5 py-6 space-y-6">
      <div>
        <h2 className="font-display text-2xl font-semibold text-[#0f172a]">
          Kiểm kê kho theo phân loại ABC — {zoneMeta.label}
        </h2>
        <p className="text-xs text-[#64748b] mt-1">
          Hỗ trợ kiểm kê luân phiên (Cycle Count) và kiểm kê toàn bộ (Full Count) theo nguyên tắc kiểm đếm mù (Blind Count).
        </p>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 border border-[#dbe3ec] bg-white divide-y sm:divide-y-0 sm:divide-x divide-[#e2e8f0]">
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Tổng số đợt kiểm kê</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f766e] mt-1">
            {sessions.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Đang chờ đếm PDA</div>
          <div className="font-mono-tabular text-2xl font-semibold text-[#0f172a] mt-1">
            {pendingCount}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748b]">Chênh lệch chờ duyệt</div>
          <div
            className={`font-mono-tabular text-2xl font-semibold mt-1 ${
              variancePendingCount > 0 ? 'text-[#b45309]' : 'text-[#15803d]'
            }`}
          >
            {variancePendingCount}
          </div>
        </div>
      </div>

      {/* Mode Selection + Session Creator */}
      <CycleCountSessionCreator
        countMode={countMode}
        onChangeMode={setCountMode}
        selectedAbcGroups={selectedAbcGroups}
        onToggleAbcGroup={toggleAbcGroup}
        abcResult={abcResult}
        inStockCount={inStockPallets.length}
        hasIncompleteFullSession={hasIncompleteFullSession}
        ccAuditor={ccAuditor}
        onChangeAuditor={setCcAuditor}
        skipUnfinishedPallets={skipUnfinishedPallets}
        onToggleSkipUnfinished={setSkipUnfinishedPallets}
        targetCount={targetPallets.length}
        isCreateDisabled={isCreateDisabled}
        onCreateSession={handleCreateSession}
      />

      {/* Sessions Overview */}
      {sessions.length > 0 && (
        <CycleCountSessionList
          sessions={sessions}
          activeSessionFilter={filterSession}
          onSelectSession={(sid) =>
            setFilterSession((prev) => (prev === sid ? 'all' : sid))
          }
        />
      )}

      {/* Task Table & Filters */}
      <CycleCountTaskTable
        sessions={sessions}
        tasks={filteredTasks}
        totalTaskCount={cycleCounts.length}
        filterSession={filterSession}
        filterAbc={filterAbc}
        filterStatus={filterStatus}
        onChangeFilterSession={setFilterSession}
        onChangeFilterAbc={setFilterAbc}
        onChangeFilterStatus={setFilterStatus}
        ccCountInputs={ccCountInputs}
        onChangeCountInput={(taskId, val) =>
          setCcCountInputs((prev) => ({ ...prev, [taskId]: val }))
        }
        onSubmitBlindCount={handleSubmitBlindCount}
        onUpdateCycleCount={onUpdateCycleCount}
        onLocateIn3D={onLocateIn3D}
      />
    </div>
  );
};

interface SessionCreatorProps {
  countMode: 'cycle' | 'full';
  onChangeMode: (m: 'cycle' | 'full') => void;
  selectedAbcGroups: AbcClass[];
  onToggleAbcGroup: (cls: AbcClass) => void;
  abcResult: ReturnType<typeof computeAbcClassification>;
  inStockCount: number;
  hasIncompleteFullSession: boolean;
  ccAuditor: string;
  onChangeAuditor: (v: string) => void;
  skipUnfinishedPallets: boolean;
  onToggleSkipUnfinished: (v: boolean) => void;
  targetCount: number;
  isCreateDisabled: boolean;
  onCreateSession: () => void;
}

const CycleCountSessionCreator: React.FC<SessionCreatorProps> = ({
  countMode,
  onChangeMode,
  selectedAbcGroups,
  onToggleAbcGroup,
  abcResult,
  inStockCount,
  hasIncompleteFullSession,
  ccAuditor,
  onChangeAuditor,
  skipUnfinishedPallets,
  onToggleSkipUnfinished,
  targetCount,
  isCreateDisabled,
  onCreateSession,
}) => {
  return (
    <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <button
          type="button"
          onClick={() => onChangeMode('cycle')}
          className={`text-left p-4 border rounded-lg transition-colors cursor-pointer ${
            countMode === 'cycle'
              ? 'border-[#0f766e] bg-[#f0fdfa]'
              : 'border-[#dbe3ec] bg-[#f8fafc] hover:border-[#94a3b8]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#0f172a]">
              Kiểm kê luân phiên (Cycle Count)
            </span>
            <span className="text-[11px] font-semibold text-[#0f766e]">
              Kho vận hành bình thường
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1.5">
            Đếm một phần pallet theo phân nhóm ABC, không gián đoạn nhập/xuất. Tần suất chuẩn: A 1 lần/tháng · B 1 lần/quý · C 1 lần/6 tháng.
          </p>
        </button>

        <button
          type="button"
          onClick={() => onChangeMode('full')}
          className={`text-left p-4 border rounded-lg transition-colors cursor-pointer ${
            countMode === 'full'
              ? 'border-[#0f766e] bg-[#f0fdfa]'
              : 'border-[#dbe3ec] bg-[#f8fafc] hover:border-[#94a3b8]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#0f172a]">
              Kiểm kê toàn bộ (Full Count)
            </span>
            <span className="text-[11px] font-semibold text-[#b45309]">
              Đóng băng nhập / xuất
            </span>
          </div>
          <p className="text-xs text-[#475569] mt-1.5">
            Đếm 100% pallet tồn kho ({inStockCount} pallet) trong một đợt, ưu tiên thứ tự khu vực từ nhóm A → B → C.
          </p>
        </button>
      </div>

      {countMode === 'cycle' ? (
        <div className="space-y-2.5 pt-2 border-t border-[#e2e8f0]">
          <div className="text-xs font-semibold text-[#334155]">
            Chọn nhóm ABC cần kiểm kê trong đợt này
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(['A', 'B', 'C'] as AbcClass[]).map((cls) => {
              const stat = abcResult.summary[cls];
              const active = selectedAbcGroups.includes(cls);
              return (
                <button
                  key={cls}
                  type="button"
                  onClick={() => onToggleAbcGroup(cls)}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 border text-left transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0f766e] bg-[#f0fdfa]'
                      : 'border-[#cbd5e1] bg-[#f8fafc] hover:bg-white'
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-block px-2 py-0.5 text-[11px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                      >
                        Nhóm {cls}
                      </span>
                      <span className="text-xs text-[#475569]">
                        {ABC_CADENCE_LABEL[cls]}
                      </span>
                    </div>
                    <div className="text-xs font-mono-tabular text-[#0f172a] mt-1">
                      {stat.count} pallet · {stat.valuePct.toFixed(1)}% giá trị
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold ${
                      active ? 'text-[#0f766e]' : 'text-[#94a3b8]'
                    }`}
                  >
                    {active ? 'Đã chọn' : 'Chọn'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="bg-[#fffbeb] border border-[#fde68a] px-4 py-3 flex items-start gap-2.5 text-xs text-[#92400e]">
          <AlertTriangle className="w-4 h-4 text-[#d97706] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold">
              Cảnh báo đóng băng kho trong thời gian kiểm kê toàn bộ
            </div>
            <p>
              Vui lòng tạm dừng tiếp nhận ASN và xuất kho (Đơn xuất) cho tới khi toàn bộ pallet trong đợt Full Count được kiểm đếm hoàn tất.
            </p>
            {hasIncompleteFullSession && (
              <p className="font-semibold text-[#b91c1c]">
                Hiện đang có đợt kiểm kê toàn bộ chưa hoàn tất — không thể tạo thêm đợt mới cho tới khi đếm xong.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Shared Creation Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-[#e2e8f0]">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <label className="text-xs text-[#475569] whitespace-nowrap">
              NV kiểm kê
            </label>
            <input
              type="text"
              value={ccAuditor}
              onChange={(e) => onChangeAuditor(e.target.value)}
              placeholder="Nhân viên kiểm kê"
              className="bg-[#f8fafc] border border-[#cbd5e1] focus:border-[#0f766e] focus:outline-none px-2.5 py-1.5 text-xs text-[#0f172a] w-44"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#334155] cursor-pointer">
            <input
              type="checkbox"
              checked={skipUnfinishedPallets}
              onChange={(e) => onToggleSkipUnfinished(e.target.checked)}
              className="accent-[#0f766e]"
            />
            <span>Bỏ qua pallet đang có nhiệm vụ chưa xong</span>
          </label>
        </div>

        <button
          type="button"
          disabled={isCreateDisabled}
          onClick={onCreateSession}
          className={`px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap ${
            isCreateDisabled
              ? 'bg-[#cbd5e1] text-[#64748b] cursor-not-allowed'
              : 'bg-[#0f766e] hover:bg-[#0d9488] text-white cursor-pointer'
          }`}
        >
          <ClipboardCheck className="w-3.5 h-3.5" />
          Tạo đợt kiểm kê ({targetCount} pallet)
        </button>
      </div>
    </div>
  );
};

interface SessionListProps {
  sessions: CountSessionSummary[];
  activeSessionFilter: string;
  onSelectSession: (sessionId: string) => void;
}

const CycleCountSessionList: React.FC<SessionListProps> = ({
  sessions,
  activeSessionFilter,
  onSelectSession,
}) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[#0f172a]">
          Các đợt kiểm kê ({sessions.length})
        </h3>
        {activeSessionFilter !== 'all' && (
          <button
            type="button"
            onClick={() => onSelectSession(activeSessionFilter)}
            className="text-xs text-[#0f766e] hover:underline cursor-pointer"
          >
            Xem tất cả đợt
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {sessions.map((s) => {
          const isActive = activeSessionFilter === s.sessionId;
          return (
            <div
              key={s.sessionId}
              className={`bg-white border rounded-xl p-4 space-y-3 transition-colors ${
                isActive ? 'border-[#0f766e] bg-[#f0fdfa]/40' : 'border-[#dbe3ec]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 ${
                    s.countMode === 'full'
                      ? 'bg-[#fef3c7] text-[#b45309]'
                      : 'bg-[#ccfbf1] text-[#0f766e]'
                  }`}
                >
                  {s.countMode === 'full' ? 'TOÀN BỘ' : 'LUÂN PHIÊN'}
                </span>
                <div className="flex items-center gap-1">
                  {s.abcClasses.map((cls) => (
                    <span
                      key={cls}
                      className={`px-1.5 py-0.5 text-[10px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                    >
                      {cls}
                    </span>
                  ))}
                </div>
              </div>

              <div className="text-xs text-[#475569] space-y-0.5">
                <div className="font-mono-tabular text-[#0f172a] font-medium">
                  {s.createdAt}
                </div>
                <div>NV kiểm kê: {s.auditor}</div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-mono-tabular">
                  <span className="text-[#475569]">
                    Tiến độ: {s.done}/{s.total}
                  </span>
                  <span className="font-semibold text-[#0f766e]">{s.pct}%</span>
                </div>
                <div className="w-full h-1.5 bg-[#e2e8f0] overflow-hidden">
                  <div
                    className="h-full bg-[#0f766e] transition-all"
                    style={{ width: `${s.pct}%` }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                <div className="font-mono-tabular text-[#475569]">
                  Khớp: <b className="text-[#15803d]">{s.matchCount}</b> · Lệch:{' '}
                  <b className="text-[#b45309]">{s.varianceCount}</b>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectSession(s.sessionId)}
                  className={`px-2.5 py-1 text-[11px] font-semibold border cursor-pointer ${
                    isActive
                      ? 'bg-[#0f766e] text-white border-[#0f766e]'
                      : 'bg-[#f8fafc] text-[#0f766e] border-[#cbd5e1] hover:border-[#0f766e]'
                  }`}
                >
                  {isActive ? 'Đang lọc đợt này' : 'Lọc bảng theo đợt'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface TaskTableProps {
  sessions: CountSessionSummary[];
  tasks: CycleCountTask[];
  totalTaskCount: number;
  filterSession: string;
  filterAbc: 'all' | AbcClass;
  filterStatus: 'all' | CycleCountTask['status'];
  onChangeFilterSession: (val: string) => void;
  onChangeFilterAbc: (val: 'all' | AbcClass) => void;
  onChangeFilterStatus: (val: 'all' | CycleCountTask['status']) => void;
  ccCountInputs: Record<string, string>;
  onChangeCountInput: (taskId: string, val: string) => void;
  onSubmitBlindCount: (task: CycleCountTask) => void;
  onUpdateCycleCount: (task: CycleCountTask, adjustedQty?: number) => void;
  onLocateIn3D: (palletId: string) => void;
}

const CycleCountTaskTable: React.FC<TaskTableProps> = ({
  sessions,
  tasks,
  totalTaskCount,
  filterSession,
  filterAbc,
  filterStatus,
  onChangeFilterSession,
  onChangeFilterAbc,
  onChangeFilterStatus,
  ccCountInputs,
  onChangeCountInput,
  onSubmitBlindCount,
  onUpdateCycleCount,
  onLocateIn3D,
}) => {
  const hasFilters =
    filterSession !== 'all' || filterAbc !== 'all' || filterStatus !== 'all';

  return (
    <div className="bg-white border border-[#dbe3ec] rounded-xl shadow-xs p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#0f766e]">
            Danh sách nhiệm vụ kiểm đếm mù ({tasks.length}/{totalTaskCount})
          </h3>
          <p className="text-xs text-[#64748b] mt-0.5">
            Tồn sổ sách luôn ẩn khi nhiệm vụ ở trạng thái chờ đếm PDA.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={filterSession}
            onChange={(e) => onChangeFilterSession(e.target.value)}
            className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
          >
            <option value="all">Tất cả đợt kiểm kê</option>
            {sessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>
                {s.countMode === 'full' ? 'Toàn bộ' : 'Luân phiên'} · {s.createdAt} ({s.done}/{s.total})
              </option>
            ))}
          </select>

          <select
            value={filterAbc}
            onChange={(e) => onChangeFilterAbc(e.target.value as 'all' | AbcClass)}
            className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
          >
            <option value="all">Tất cả nhóm ABC</option>
            <option value="A">Nhóm A</option>
            <option value="B">Nhóm B</option>
            <option value="C">Nhóm C</option>
          </select>

          <select
            value={filterStatus}
            onChange={(e) =>
              onChangeFilterStatus(e.target.value as 'all' | CycleCountTask['status'])
            }
            className="bg-[#f8fafc] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#0f172a]"
          >
            <option value="all">Tất cả trạng thái</option>
            <option value="pending">Chờ đếm PDA</option>
            <option value="counted_match">Khớp sổ sách</option>
            <option value="variance_pending">Chênh lệch chờ duyệt</option>
            <option value="approved">Đã phê duyệt điều chỉnh</option>
          </select>

          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                onChangeFilterSession('all');
                onChangeFilterAbc('all');
                onChangeFilterStatus('all');
              }}
              className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] px-2.5 py-1.5 text-xs text-[#334155] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Xóa lọc
            </button>
          )}
        </div>
      </div>

      {tasks.length === 0 ? (
        <div className="border border-dashed border-[#cbd5e1] bg-[#f8fafc] p-8 text-center space-y-2">
          <div className="text-xs font-medium text-[#334155]">
            Không có nhiệm vụ kiểm kê nào thỏa điều kiện lọc hiện tại.
          </div>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                onChangeFilterSession('all');
                onChangeFilterAbc('all');
                onChangeFilterStatus('all');
              }}
              className="text-xs text-[#0f766e] font-semibold hover:underline cursor-pointer"
            >
              Hiển thị tất cả nhiệm vụ
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto border border-[#dbe3ec]">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-[#f1f5f9] text-[#64748b] border-b border-[#dbe3ec] text-left">
                <th className="py-2.5 px-3">Vị trí</th>
                <th className="py-2.5 px-3">ABC</th>
                <th className="py-2.5 px-3">LPN / Pallet</th>
                <th className="py-2.5 px-3">Mã lô</th>
                <th className="py-2.5 px-3">Mặt hàng</th>
                <th className="py-2.5 px-3 text-right">Tồn sổ sách</th>
                <th className="py-2.5 px-3 text-right">Đếm thực tế (PDA)</th>
                <th className="py-2.5 px-3">Kết quả đối soát</th>
                <th className="py-2.5 px-3">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e2e8f0]">
              {tasks.map((cc) => {
                const isPending = cc.status === 'pending';
                const diff =
                  cc.countedQty !== null ? cc.countedQty - cc.bookQty : null;
                const cls: AbcClass = cc.abcClass || 'C';
                return (
                  <tr key={cc.id} className="hover:bg-[#0f766e]/[0.04]">
                    <td className="py-2.5 px-3 font-mono-tabular text-[#0f766e] font-semibold whitespace-nowrap">
                      {cc.locationCode}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-block px-2 py-0.5 text-[11px] font-semibold font-mono-tabular ${ABC_BADGE_STYLE[cls]}`}
                      >
                        {cls}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                      {cc.lpnCode}{' '}
                      <span className="text-[#64748b]">({cc.palletCode})</span>
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-[#334155] whitespace-nowrap">
                      {cc.lotNumber}
                    </td>
                    <td className="py-2.5 px-3 text-[#0f172a]">{cc.itemName}</td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right whitespace-nowrap">
                      {isPending ? (
                        <span className="text-[#64748b] inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" /> Ẩn (Blind)
                        </span>
                      ) : (
                        cc.bookQty
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular text-right">
                      {isPending ? (
                        <input
                          type="number"
                          min={0}
                          value={ccCountInputs[cc.id] ?? ''}
                          onChange={(e) => onChangeCountInput(cc.id, e.target.value)}
                          placeholder="Nhập SL..."
                          className="w-20 bg-[#f8fafc] border border-[#cbd5e1] px-2 py-1 text-right text-xs font-mono-tabular text-[#0f172a]"
                        />
                      ) : (
                        cc.countedQty
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                      {cc.status === 'pending' && (
                        <span className="text-[#64748b]">Chờ đếm PDA</span>
                      )}
                      {cc.status === 'counted_match' && (
                        <span className="text-[#15803d]">Khớp sổ sách (0)</span>
                      )}
                      {cc.status === 'variance_pending' && (
                        <span className="text-[#b45309]">
                          Chênh lệch {diff! > 0 ? `+${diff}` : diff}
                        </span>
                      )}
                      {cc.status === 'approved' && (
                        <span className="text-[#0284c7]">Đã phê duyệt điều chỉnh</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {cc.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => onSubmitBlindCount(cc)}
                            className="bg-[#0284c7] hover:bg-[#0369a1] text-white font-semibold px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                          >
                            Gửi kết quả PDA
                          </button>
                        )}
                        {cc.status === 'variance_pending' && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateCycleCount(
                                { ...cc, status: 'approved' },
                                cc.countedQty ?? undefined
                              )
                            }
                            className="bg-[#0f766e] hover:bg-[#0d9488] text-white font-semibold px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                          >
                            Phê duyệt điều chỉnh
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onLocateIn3D(cc.palletId)}
                          className="bg-[#f8fafc] hover:bg-[#e2e8f0] border border-[#cbd5e1] text-[#334155] px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                          title="Định vị trên Kho 3D"
                        >
                          <MapPin className="w-3 h-3 text-[#0f766e]" />
                          3D
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
