export type OrientMode = 'length' | 'width';

export type WarehouseZoneId = 'normal' | 'material' | 'cold';
export type WarehouseRule = 'FIFO' | 'LIFO' | 'FEFO';
export type AbcClass = 'A' | 'B' | 'C';

export interface WarehouseZoneMeta {
  id: WarehouseZoneId;
  label: string;
  rule: WarehouseRule;
  ruleTitle: string;
  ruleDesc: string;
  defaultStorageType: StorageType;
}

export interface WarehouseParams {
  orientation: OrientMode;
  L: number;
  W: number;
  H: number;
  plL: number;
  plW: number;
  plH: number;
  aisle: number;
  lvlGap: number;
  topGap: number;
  wallGap: number;
  wgtPerPallet: number;
  volPerPallet: number;
}

export interface WarehouseLayout {
  perRow: number;
  numRows: number;
  levels: number;
  total: number;
  rowOffsets: number[];
  A: number;
  note: string | null;
  usableL: number;
  usableW: number;
  usableH: number;
  spacingUsable: number;
  alongLength: boolean;
}

export interface UploadedFileItem {
  name: string;
  dataUrl: string;
}

export type QcStatus = 'available' | 'quarantine' | 'locked';
export type StorageType = 'normal' | 'cold' | 'fragile';

export interface MovementLogEntry {
  id: string;
  time: string;
  action: 'ASN_CREATED' | 'STAGING' | 'QC_PASSED' | 'QC_QUARANTINE' | 'PUT_AWAY' | 'RELOCATE' | 'CYCLE_COUNT' | 'OUTBOUND';
  fromLoc: string;
  toLoc: string;
  actor: string;
  note?: string;
}

export interface PalletRecord {
  id: string;
  code: string;
  parentBatch?: string;
  batchIndex?: string;
  name: string;
  dateIn: string;
  dateOut: string;
  qty: number;
  unit: string;
  price: number;
  unitWeight: number;
  expiry: string;
  note: string;
  receiverName: string;
  delivererName: string;
  truckPlate: string;
  company: string;
  cccd?: string;
  onlineConfirm?: string;
  docTypes?: string[];
  docFiles?: Record<string, UploadedFileItem[]>;
  docOther?: string;
  sealPhotos?: UploadedFileItem[];
  /** Explicit 3D rack slot index (0 .. capacity-1). Updated whenever moved in 3D. */
  slotIndex?: number;
  /** True when user manually placed/moved this pallet off the recommended slot; auto-sync preserves it until next sync event. */
  slotLocked?: boolean;

  // WMS SOP-WMS-01 & ABC Lot / LPN fields
  skuCode?: string;
  category?: string;
  gs1Barcode?: string;
  productGroup?: string;
  abcClass?: AbcClass;
  lpnCode?: string;
  lotNumber?: string;
  supplierLot?: string;
  mfgDate?: string;
  qcStatus?: QcStatus;
  qcInspector?: string;
  storageType?: StorageType;
  asnCode?: string;
  putAwayVerified?: boolean;
  createdAtMs?: number;
  staged?: { orderId: string; doCode: string; at: string };
  movementHistory?: MovementLogEntry[];
}

export type AsnStage =
  | 'scheduled'
  | 'staging'
  | 'qc_done'
  | 'putaway_ready'
  | 'completed';

export interface AsnRecord {
  id: string;
  asnCode: string;
  poCode: string;
  skuCode?: string;
  category?: string;
  gs1Barcode?: string;
  supplier: string;
  productGroup?: string;
  itemName: string;
  expectedQty: number;
  palletCount: number;
  unit: string;
  unitWeight: number;
  unitVolume: number;
  price: number;
  dock: string;
  eta: string;
  storageType: StorageType;
  truckPlate: string;
  sealCode: string;
  stage: AsnStage;
  // Step 2: Staging & Anomaly
  outerCondition: 'ok' | 'damaged';
  anomalyNote: string;
  anomalyPhotos: UploadedFileItem[];
  // Step 3: QC & Lot
  qcInspector: string;
  lotNumber: string;
  supplierLot: string;
  mfgDate: string;
  expiryDate: string;
  passedQty: number;
  failedQty: number;
  // Step 4: LPN & PDA Scan
  lpnList: string[];
  scannedLpns: string[];
  varianceConfirmed: boolean;
  // Step 5: Put-away tracking
  createdPalletIds: string[];
  putAwayDoneIds: string[];
}

export interface CycleCountTask {
  id: string;
  createdAt: string;
  palletId: string;
  palletCode: string;
  lpnCode: string;
  lotNumber: string;
  itemName: string;
  locationCode: string;
  bookQty: number;
  unitPrice?: number;
  countedQty: number | null;
  status: 'pending' | 'counted_match' | 'variance_pending' | 'approved' | 'cancelled';
  auditor: string;
  note: string;
  countMode?: 'cycle' | 'full';
  sessionId?: string;
  abcClass?: AbcClass;
  slotIndex?: number;
  isSlot?: boolean;
  scope?: 'zone' | 'all';
  scopeZoneId?: WarehouseZoneId;
}

export interface ZoneStore {
  params: WarehouseParams;
  pallets: PalletRecord[];
  ioRecords: IoRecord[];
  asns: AsnRecord[];
  cycleCounts: CycleCountTask[];
  outboundOrders: OutboundOrder[];
}

export interface IoPalletSummary {
  code: string;
  name: string;
  qty: number;
  unit: string;
  lotNumber?: string;
  lpnCode?: string;
  expiry?: string;
  abcClass?: AbcClass;
}

export interface IoRecord {
  id: string;
  type: 'in' | 'out';
  strategy?: 'FEFO' | 'FIFO' | 'LIFO' | 'MANUAL';
  contType: string;
  truck: string;
  cont: string;
  seal: string;
  person: string;
  cccd: string;
  time: string;
  note: string;
  palletsInfo: IoPalletSummary[];
  totalPallets: number;
  totalVal: number;
  totalWgt: number;
  signature: string | null;
  photos: UploadedFileItem[];
}

export type OutboundOrderStatus =
  | 'draft'
  | 'allocated'
  | 'picking'
  | 'packed'
  | 'awaiting_approval'
  | 'shipped'
  | 'cancelled';

export interface OutboundRequestedItem {
  skuKey: string;
  skuCode?: string;
  name: string;
  qtyRequested: number;
  unit: string;
}

export interface OutboundPackItem {
  palletId: string;
  lpnVerified: boolean;
  actualQty: number;
  actualWeight: number;
  condition: 'ok' | 'damaged';
  note?: string;
  photos?: UploadedFileItem[];
}

export interface OutboundOrder {
  id: string;
  doCode: string;
  customer: string;
  receiverNote: string;
  dock: string;
  plannedTime: string;
  requestedItems: OutboundRequestedItem[];
  status: OutboundOrderStatus;
  allocatedPalletIds: string[];
  pickQtyByPallet?: Record<string, number>;
  pickedPalletIds: string[];
  packedPalletIds: string[];
  packDetails?: Record<string, OutboundPackItem>;
  strategy: 'FIFO' | 'LIFO' | 'FEFO';
  zoneId: WarehouseZoneId;
  createdAt: string;
  handedOverAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  approvalNote?: string;
  rejectReason?: string;
  contType?: string;
  truck?: string;
  container?: string;
  seal?: string;
  driver?: string;
  cccd?: string;
  signature?: string | null;
  photos?: UploadedFileItem[];
  ioRecordId?: string;
  note: string;
}

export type InteractionMode = 'select' | 'drag' | 'simulate';
export type CameraPreset = 'overview' | 'top' | 'aisle' | 'dock';
export type ColorViewMode = 'level' | 'lotStatus' | 'abc';

export interface PalletMoveCommand {
  id: string;
  kind: 'relocate' | 'inbound' | 'outbound';
  source?: 'putaway' | 'outbound_pick';
  orderId?: string;
  pickQty?: number;
  palletId: string;
  palletCode: string;
  palletName: string;
  fromSlot: number | null;
  toSlot: number | null;
}

export interface SlotCoord {
  row: number;
  col: number;
  lvl: number;
}
