import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink, Router } from '@angular/router';
import { ApiService } from '../../services/api.service';

export type UserRoleOption = 'admin' | 'staff' | 'customer';
export type AccountFilterTab = 'admin' | 'staff' | 'customer' | 'all';
export type AdminTabType = 'catalog' | 'inventory' | 'orders' | 'customers' | 'loyalty' | 'reports';

export interface SimpleLoyaltyReward {
  id: string;
  label: string;
  pointsCost: number;
}

export interface SimpleLoyaltyConfig {
  enabled: boolean;
  goalStamps: number;
  pointsPerOrder: number;
  rewards: SimpleLoyaltyReward[];
}

export interface CustomerLoyaltyRecord {
  storageKey: string;
  customerId: string | number | null;
  customerName: string;
  customerEmail: string;
  stamps: number;
  points: number;
  selectedReward: string;
  earnedReward: string | null;
  rewardUnlocked: boolean;
  awardedOrderIds: string[];
  lastOrderDateKey: string | null;
  editStamps: number;
  editPoints: number;
  editReward: string;
}

export interface CompletedOrderDateGroup {
  monthKey: string;
  monthLabel: string;
  monthOrderCount: number;
  monthRevenue: number;
  dateKey: string;
  dateLabel: string;
  completedCount: number;
  dateRevenue: number;
  orders: any[];
}

export interface OrderPassLogDateGroup {
  dateKey: string;
  dateLabel: string;
  orderCount: number;
  paidRevenue: number;
  orders: any[];
}

export interface RevenueChartPoint {
  label: string;
  revenue: number;
  ordersCount: number;
  heightPercent: number;
}

const LOYALTY_CONFIG_STORAGE_KEY = 'mrHungryLoyaltySimpleConfig';
const SYNC_CHANNEL_NAME = 'mr_hungry_sync';

@Component({
  selector: 'app-admin-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './admin-dashboard.html',
  styleUrl: './admin-dashboard.css'
})
export class AdminDashboard implements OnInit, OnDestroy {
  isLoading: boolean = true;
  activeTab: AdminTabType = 'catalog';
  isAdminUser: boolean = false;
  currentUser: any = null;

  // Cross-tab & Admin/Staff sync channel
  private syncChannel: BroadcastChannel | null = null;
  private pollTimer: any = null;

  loadingMessages: string[] = [
    'Synchronizing MySQL catalog & pricing...',
    'Checking real-time inventory levels...',
    'Loading active customer orders & QR passes...',
    'Preparing Master Admin workspace...'
  ];
  currentLoadingMessage: string = this.loadingMessages[0];
  private messageInterval: any;

  categories: string[] = [
    'rice meals',
    'pasta',
    'fries & sides',
    'burgers & sandwiches',
    'drinks',
    'desserts'
  ];

  selectedFilterCategory: string = 'ALL';
  selectedCompletedMonthFilter: string = 'ALL';
  selectedAccountFilter: AccountFilterTab = 'admin';

  menuItems: any[] = [];
  customers: any[] = [];
  orders: any[] = [];
  salesStats = { totalRevenue: 0, totalOrders: 0, pendingOrders: 0 };

  restockAmounts: Record<number, number> = {};

  // Simple Loyalty System State
  loyaltyConfig: SimpleLoyaltyConfig = this.getDefaultLoyaltyConfig();
  customerLoyaltyList: CustomerLoyaltyRecord[] = [];
  newRewardForm = {
    label: '',
    pointsCost: 50
  };
  editingRewardId: string | null = null;
  editRewardDraft = {
    label: '',
    pointsCost: 50
  };
  rewardToDeleteId: string | null = null;
  showDeleteRewardModal: boolean = false;
  loyaltyRecordToDelete: CustomerLoyaltyRecord | null = null;
  showDeleteCustomerLoyaltyModal: boolean = false;

  // Role modal state
  showRoleModal: boolean = false;
  selectedUserForRole: any = null;
  pendingRole: UserRoleOption = 'admin';

  // Customer order history modal state
  selectedCustomerForHistory: any = null;
  customerOrders: any[] = [];

  // Order receipt modal state
  selectedOrderReceipt: any = null;

  newItem: {
    name: string;
    category: string;
    description: string;
    price: number | null;
    stock: number;
    image_url: string;
  } = {
    name: '',
    category: 'burgers & sandwiches',
    description: '',
    price: null,
    stock: 50,
    image_url: ''
  };

  editingId: number | null = null;
  selectedFile: File | null = null;
  imagePreview: string | ArrayBuffer | null = null;
  selectedFileName: string = '';

  showCustomAlert: boolean = false;
  customAlertMessage: string = '';

  itemToDeleteId: number | null = null;
  showDeleteConfirmModal: boolean = false;

  constructor(
    private apiService: ApiService,
    private cdr: ChangeDetectorRef,
    private router: Router
  ) {}

  ngOnInit(): void {
    const sessionData = localStorage.getItem('currentUser');
    if (sessionData) {
      try {
        const user = JSON.parse(sessionData);
        this.currentUser = user;
        this.isAdminUser = String(user?.role || '').toLowerCase().trim() === 'admin';
      } catch {
        this.currentUser = null;
        this.isAdminUser = false;
      }
    }

    this.setupRealtimeSync();
    this.loadLoyaltyConfig();
    this.loadAdminData();
  }

  ngOnDestroy(): void {
    this.stopLoadingMessages();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.syncChannel) {
      this.syncChannel.close();
      this.syncChannel = null;
    }
  }

  private setupRealtimeSync(): void {
    if (typeof BroadcastChannel !== 'undefined') {
      this.syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      this.syncChannel.onmessage = (event: MessageEvent) => {
        const msg = event?.data;
        if (!msg || msg.source === 'admin') return;
        if (msg.type === 'ORDERS_UPDATED') {
          this.fetchOrders(false);
        } else if (msg.type === 'STOCK_UPDATED' || msg.type === 'CATALOG_UPDATED') {
          this.fetchCatalog();
        }
      };
    }

    this.pollTimer = setInterval(() => {
      if (this.activeTab === 'orders' || this.activeTab === 'reports' || this.activeTab === 'loyalty') {
        this.fetchOrders(false);
      } else if (this.activeTab === 'inventory' || this.activeTab === 'catalog') {
        this.fetchCatalog();
      }
    }, 8000);
  }

  private broadcastSync(type: 'ORDERS_UPDATED' | 'STOCK_UPDATED' | 'CATALOG_UPDATED'): void {
    if (this.syncChannel) {
      this.syncChannel.postMessage({ type, source: 'admin', at: Date.now() });
    }
    localStorage.setItem('mrHungryLastSync', JSON.stringify({ type, source: 'admin', at: Date.now() }));
  }

  goToStaffDashboard(): void {
    this.router.navigate(['/kiosk']);
  }

  goToAdminDashboard(): void {
    this.router.navigate(['/admin-dashboard']);
  }

  logout(): void {
    localStorage.removeItem('currentUser');
    this.currentUser = null;
    this.isAdminUser = false;
    this.router.navigate(['/login']);
  }

  // ==========================================
  // SEPARATED ACCOUNTS (ADMIN / STAFF / CUSTOMER)
  // ==========================================
  get adminAccounts(): any[] {
    return this.customers.filter(u => String(u.role || '').toLowerCase() === 'admin');
  }

  get staffAccounts(): any[] {
    return this.customers.filter(u => String(u.role || '').toLowerCase() === 'staff');
  }

  get customerAccounts(): any[] {
    return this.customers.filter(u => String(u.role || 'customer').toLowerCase() === 'customer');
  }

  get filteredAccounts(): any[] {
    if (this.selectedAccountFilter === 'admin') return this.adminAccounts;
    if (this.selectedAccountFilter === 'staff') return this.staffAccounts;
    if (this.selectedAccountFilter === 'customer') return this.customerAccounts;
    return [
      ...this.adminAccounts,
      ...this.staffAccounts,
      ...this.customerAccounts
    ];
  }

  // ==========================================
  // SIMPLE LOYALTY CARD, DAILY ORDER POINTS & AUTO REWARDS
  // ==========================================
  private getDefaultLoyaltyConfig(): SimpleLoyaltyConfig {
    return {
      enabled: true,
      goalStamps: 10,
      pointsPerOrder: 10,
      rewards: [
        { id: 'rew-1', label: 'Free Drink', pointsCost: 50 },
        { id: 'rew-2', label: 'Free Fries', pointsCost: 70 },
        { id: 'rew-3', label: '₱30 Off Order', pointsCost: 100 }
      ]
    };
  }

  private getTodayDateKey(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  private doesOrderMatchCustomer(ord: any, rec: CustomerLoyaltyRecord): boolean {
    const recId = rec.customerId !== undefined && rec.customerId !== null ? String(rec.customerId).trim() : '';
    const recEmail = rec.customerEmail ? String(rec.customerEmail).toLowerCase().trim() : '';
    const recName = rec.customerName ? String(rec.customerName).toLowerCase().trim() : '';

    const ordId = ord.customerId !== undefined && ord.customerId !== null ? String(ord.customerId).trim() : '';
    const ordEmail = ord.customerEmail ? String(ord.customerEmail).toLowerCase().trim() : '';
    const ordName = String(ord.customer || '').toLowerCase().trim();

    if (recId && ordId && recId === ordId) return true;
    if (recEmail && ordEmail && recEmail === ordEmail) return true;
    if (recName && ordName && recName === ordName) return true;
    return false;
  }

  loadLoyaltyConfig(): void {
    try {
      const raw = localStorage.getItem(LOYALTY_CONFIG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const defaults = this.getDefaultLoyaltyConfig();
        this.loyaltyConfig = {
          enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : defaults.enabled,
          goalStamps: Math.max(1, Number(parsed.goalStamps) || defaults.goalStamps),
          pointsPerOrder: Math.max(0, Number(parsed.pointsPerOrder) ?? defaults.pointsPerOrder),
          rewards: Array.isArray(parsed.rewards) && parsed.rewards.length > 0
            ? parsed.rewards.map((r: any, idx: number) => ({
                id: r.id || `rew-${idx}`,
                label: String(r.label || 'Reward'),
                pointsCost: Math.max(0, Number(r.pointsCost) || 0)
              }))
            : defaults.rewards
        };
      } else {
        this.loyaltyConfig = this.getDefaultLoyaltyConfig();
      }
    } catch {
      this.loyaltyConfig = this.getDefaultLoyaltyConfig();
    }
    this.refreshCustomerLoyaltyRecords(true);
  }

  saveLoyaltyConfig(showToast: boolean = true): void {
    this.loyaltyConfig.goalStamps = Math.max(1, Number(this.loyaltyConfig.goalStamps) || 10);
    this.loyaltyConfig.pointsPerOrder = Math.max(0, Number(this.loyaltyConfig.pointsPerOrder) || 0);
    localStorage.setItem(LOYALTY_CONFIG_STORAGE_KEY, JSON.stringify(this.loyaltyConfig));
    this.refreshCustomerLoyaltyRecords(true);
    if (showToast) {
      this.showAlert('Loyalty settings saved!');
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  resetLoyaltyConfigToDefault(): void {
    this.loyaltyConfig = this.getDefaultLoyaltyConfig();
    this.editingRewardId = null;
    localStorage.setItem(LOYALTY_CONFIG_STORAGE_KEY, JSON.stringify(this.loyaltyConfig));
    this.refreshCustomerLoyaltyRecords(true);
    this.showAlert('Loyalty settings reset to default.');
  }

  addLoyaltyReward(): void {
    const label = this.newRewardForm.label.trim();
    if (!label) {
      this.showAlert('Please enter a reward name.');
      return;
    }

    this.loyaltyConfig.rewards.push({
      id: `rew-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      label,
      pointsCost: Math.max(0, Number(this.newRewardForm.pointsCost) || 0)
    });

    this.newRewardForm = { label: '', pointsCost: 50 };
    this.saveLoyaltyConfig(true);
  }

  startEditReward(reward: SimpleLoyaltyReward): void {
    this.editingRewardId = reward.id;
    this.editRewardDraft = {
      label: reward.label,
      pointsCost: reward.pointsCost
    };
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  cancelEditReward(): void {
    this.editingRewardId = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  saveEditedReward(reward: SimpleLoyaltyReward): void {
    if (!this.editRewardDraft.label.trim()) {
      this.showAlert('Reward name cannot be empty.');
      return;
    }
    reward.label = this.editRewardDraft.label.trim();
    reward.pointsCost = Math.max(0, Number(this.editRewardDraft.pointsCost) || 0);
    this.editingRewardId = null;
    this.saveLoyaltyConfig(true);
  }

  promptDeleteReward(rewardId: string): void {
    this.rewardToDeleteId = rewardId;
    this.showDeleteRewardModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeDeleteRewardModal(): void {
    this.showDeleteRewardModal = false;
    this.rewardToDeleteId = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  confirmDeleteReward(): void {
    if (!this.rewardToDeleteId) return;
    const id = this.rewardToDeleteId;
    this.closeDeleteRewardModal();
    this.loyaltyConfig.rewards = this.loyaltyConfig.rewards.filter(r => r.id !== id);
    this.saveLoyaltyConfig(true);
  }

  getQualifiedReward(points: number): SimpleLoyaltyReward | null {
    const pts = Math.max(0, Number(points) || 0);
    if (!this.loyaltyConfig.enabled || !Array.isArray(this.loyaltyConfig.rewards)) {
      return null;
    }

    const eligible = this.loyaltyConfig.rewards
      .filter(r => (Number(r.pointsCost) || 0) > 0 && pts >= (Number(r.pointsCost) || 0))
      .sort((a, b) => (Number(b.pointsCost) || 0) - (Number(a.pointsCost) || 0));

    return eligible.length > 0 ? eligible[0] : null;
  }

  applyAutomaticRewardForPoints(rec: CustomerLoyaltyRecord, notifyOnNewAward: boolean = false): void {
    const pts = Math.max(0, Number(rec.editPoints) || 0);
    const qualified = this.getQualifiedReward(pts);
    const previousEarned = rec.earnedReward;

    if (qualified) {
      rec.earnedReward = qualified.label;
      rec.selectedReward = qualified.label;
      rec.editReward = qualified.label;
      rec.rewardUnlocked = true;

      if (notifyOnNewAward && previousEarned !== qualified.label) {
        this.showAlert(
          `${rec.customerName} reached ${pts} pts and automatically received "${qualified.label}" (${qualified.pointsCost} pts)!`
        );
      }
    } else {
      rec.earnedReward = null;
      const goal = Math.max(1, Number(this.loyaltyConfig.goalStamps) || 10);
      rec.rewardUnlocked = (Number(rec.editStamps) || 0) >= goal;
      if (!rec.editReward && this.loyaltyConfig.rewards[0]) {
        rec.editReward = this.loyaltyConfig.rewards[0].label;
        rec.selectedReward = this.loyaltyConfig.rewards[0].label;
      }
    }
  }

  applyDailyOrderPoints(notifyOnNewOrderPoints: boolean = false): void {
    if (!this.loyaltyConfig.enabled) return;

    const todayKey = this.getTodayDateKey();
    const ptsPerOrder = Math.max(0, Number(this.loyaltyConfig.pointsPerOrder) || 0);
    const todaysOrders = this.orders.filter(ord => ord.dateKey === todayKey);

    if (todaysOrders.length === 0) return;

    let anyUpdated = false;
    const awardedMessages: string[] = [];

    for (const rec of this.customerLoyaltyList) {
      const existingAwardedIds = new Set(rec.awardedOrderIds || []);
      const customerTodaysOrders = todaysOrders.filter(ord => this.doesOrderMatchCustomer(ord, rec));
      const newOrdersToday = customerTodaysOrders.filter(ord => {
        const orderKey = String(ord.passCode || ord.id || '');
        return orderKey && !existingAwardedIds.has(orderKey);
      });

      if (newOrdersToday.length > 0) {
        anyUpdated = true;
        const addedPoints = newOrdersToday.length * ptsPerOrder;
        const addedStamps = newOrdersToday.length;

        rec.editPoints = Math.max(0, (Number(rec.editPoints) || 0) + addedPoints);
        rec.points = rec.editPoints;

        rec.editStamps = Math.max(0, (Number(rec.editStamps) || 0) + addedStamps);
        rec.stamps = rec.editStamps;

        rec.lastOrderDateKey = todayKey;
        rec.awardedOrderIds = [
          ...Array.from(existingAwardedIds),
          ...newOrdersToday.map(o => String(o.passCode || o.id || ''))
        ];

        this.applyAutomaticRewardForPoints(rec, false);
        this.persistCustomerLoyaltyRecord(rec);

        if (notifyOnNewOrderPoints) {
          awardedMessages.push(
            `${rec.customerName} ordered today (${todayKey}) and received +${addedPoints} pts & +${addedStamps} stamp` +
            (rec.earnedReward ? ` -> unlocked "${rec.earnedReward}"!` : '!')
          );
        }
      }
    }

    if (anyUpdated) {
      this.cdr.markForCheck();
      this.cdr.detectChanges();
      if (notifyOnNewOrderPoints && awardedMessages.length > 0) {
        this.showAlert(awardedMessages.join(' '));
      }
    }
  }

  onCustomerPointsInputChange(rec: CustomerLoyaltyRecord, rawValue: number | string): void {
    rec.editPoints = Math.max(0, Number(rawValue) || 0);
    rec.points = rec.editPoints;
    this.applyAutomaticRewardForPoints(rec, true);
    this.persistCustomerLoyaltyRecord(rec);
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  refreshCustomerLoyaltyRecords(syncDailyOrders: boolean = false): void {
    const defaultReward = this.loyaltyConfig.rewards[0]?.label || 'Free Drink';
    const recordsMap = new Map<string, CustomerLoyaltyRecord>();

    const upsertFromKey = (key: string, fallbackUser?: any) => {
      if (!key.startsWith('mrHungryLoyalty_') || key === LOYALTY_CONFIG_STORAGE_KEY) return;
      let parsed: any = {};
      try {
        parsed = JSON.parse(localStorage.getItem(key) || '{}') || {};
      } catch {
        parsed = {};
      }

      const stamps = Math.max(0, Number(parsed.stamps) || 0);
      const points = Math.max(0, Number(parsed.points) ?? stamps * (this.loyaltyConfig.pointsPerOrder || 10));
      const selectedReward = parsed.selectedReward || defaultReward;

      const record: CustomerLoyaltyRecord = {
        storageKey: key,
        customerId: fallbackUser?.id ?? parsed.customerId ?? null,
        customerName: fallbackUser?.name || fallbackUser?.username || key.replace('mrHungryLoyalty_', ''),
        customerEmail: fallbackUser?.email || parsed.customerEmail || '',
        stamps,
        points,
        selectedReward,
        earnedReward: parsed.earnedReward || null,
        rewardUnlocked: Boolean(parsed.rewardUnlocked),
        awardedOrderIds: Array.isArray(parsed.awardedOrderIds) ? parsed.awardedOrderIds : [],
        lastOrderDateKey: parsed.lastOrderDateKey || null,
        editStamps: stamps,
        editPoints: points,
        editReward: selectedReward
      };

      this.applyAutomaticRewardForPoints(record, false);
      record.points = record.editPoints;
      record.stamps = record.editStamps;
      this.persistCustomerLoyaltyRecord(record);

      recordsMap.set(key, record);
    };

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('mrHungryLoyalty_') && k !== LOYALTY_CONFIG_STORAGE_KEY) {
        upsertFromKey(k);
      }
    }

    this.customerAccounts.forEach(u => {
      const rawKey = u.id ?? u.email ?? u.name;
      if (rawKey !== undefined && rawKey !== null && String(rawKey).trim() !== '') {
        upsertFromKey(`mrHungryLoyalty_${String(rawKey).toLowerCase()}`, u);
      }
    });

    this.customerLoyaltyList = Array.from(recordsMap.values());

    if (syncDailyOrders) {
      this.applyDailyOrderPoints(false);
    }

    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  private persistCustomerLoyaltyRecord(rec: CustomerLoyaltyRecord): void {
    const goal = Math.max(1, Number(this.loyaltyConfig.goalStamps) || 10);
    const qualified = this.getQualifiedReward(rec.points);
    const unlockedByStamps = (Number(rec.stamps) || 0) >= goal;

    localStorage.setItem(
      rec.storageKey,
      JSON.stringify({
        customerId: rec.customerId,
        customerEmail: rec.customerEmail,
        stamps: Math.max(0, Number(rec.stamps) || 0),
        points: Math.max(0, Number(rec.points) || 0),
        goal,
        rewardUnlocked: Boolean(qualified || unlockedByStamps || rec.rewardUnlocked),
        earnedReward: qualified ? qualified.label : (rec.earnedReward || null),
        selectedReward: qualified ? qualified.label : (rec.selectedReward || (this.loyaltyConfig.rewards[0]?.label || 'Free Drink')),
        awardedOrderIds: rec.awardedOrderIds || [],
        lastOrderDateKey: rec.lastOrderDateKey || null
      })
    );
  }

  saveCustomerLoyalty(rec: CustomerLoyaltyRecord): void {
    rec.stamps = Math.max(0, Number(rec.editStamps) || 0);
    rec.editPoints = Math.max(0, Number(rec.editPoints) || 0);
    rec.points = rec.editPoints;

    const qualified = this.getQualifiedReward(rec.points);
    if (qualified) {
      rec.earnedReward = qualified.label;
      rec.selectedReward = qualified.label;
      rec.editReward = qualified.label;
      rec.rewardUnlocked = true;
    } else {
      rec.selectedReward = rec.editReward || (this.loyaltyConfig.rewards[0]?.label || 'Free Drink');
      rec.earnedReward = null;
    }

    this.persistCustomerLoyaltyRecord(rec);
    this.showAlert(
      qualified
        ? `Saved loyalty for ${rec.customerName}. Awarded "${qualified.label}" (${qualified.pointsCost} pts)!`
        : `Saved loyalty for ${rec.customerName}.`
    );
  }

  adjustCustomerPoints(rec: CustomerLoyaltyRecord, deltaPoints: number): void {
    rec.editPoints = Math.max(0, (Number(rec.editPoints) || 0) + deltaPoints);
    rec.points = rec.editPoints;
    this.applyAutomaticRewardForPoints(rec, true);
    this.persistCustomerLoyaltyRecord(rec);
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  adjustCustomerStamps(rec: CustomerLoyaltyRecord, deltaStamps: number): void {
    rec.editStamps = Math.max(0, (Number(rec.editStamps) || 0) + deltaStamps);
    rec.stamps = rec.editStamps;
    this.persistCustomerLoyaltyRecord(rec);
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  promptDeleteCustomerLoyalty(rec: CustomerLoyaltyRecord): void {
    this.loyaltyRecordToDelete = rec;
    this.showDeleteCustomerLoyaltyModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeDeleteCustomerLoyaltyModal(): void {
    this.showDeleteCustomerLoyaltyModal = false;
    this.loyaltyRecordToDelete = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  confirmDeleteCustomerLoyalty(): void {
    if (!this.loyaltyRecordToDelete) return;
    const target = this.loyaltyRecordToDelete;
    this.closeDeleteCustomerLoyaltyModal();
    localStorage.removeItem(target.storageKey);
    this.refreshCustomerLoyaltyRecords(true);
    this.showAlert(`Removed loyalty record for ${target.customerName}.`);
  }

  // ==========================================
  // REVENUE GRAPH DATA (BESIDE ACTIVE QUEUE IN REPORTS)
  // ==========================================
  get revenueChartPoints(): RevenueChartPoint[] {
    const paidOrders = this.orders.filter(o => o.paymentStatus === 'PAID');
    const byDate = new Map<string, { label: string; revenue: number; ordersCount: number; sortKey: string }>();

    paidOrders.forEach(ord => {
      const dt = ord.rawDate instanceof Date && !isNaN(ord.rawDate.getTime()) ? ord.rawDate : new Date();
      const sortKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const label = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const curr = byDate.get(sortKey) || { label, revenue: 0, ordersCount: 0, sortKey };
      curr.revenue += Number(ord.total) || 0;
      curr.ordersCount += 1;
      byDate.set(sortKey, curr);
    });

    const sorted = Array.from(byDate.values())
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      .slice(-8);

    const maxRev = Math.max(...sorted.map(p => p.revenue), 1);
    return sorted.map(p => ({
      label: p.label,
      revenue: p.revenue,
      ordersCount: p.ordersCount,
      heightPercent: Math.max(8, Math.round((p.revenue / maxRev) * 100))
    }));
  }

  // Recent Order Passes Log grouped by date
  get groupedOrderPassLogs(): OrderPassLogDateGroup[] {
    const groupsMap = new Map<string, OrderPassLogDateGroup>();

    this.orders.forEach(ord => {
      const dt = ord.rawDate instanceof Date && !isNaN(ord.rawDate.getTime()) ? ord.rawDate : new Date();
      const dateKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const dateLabel = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

      if (!groupsMap.has(dateKey)) {
        groupsMap.set(dateKey, {
          dateKey,
          dateLabel,
          orderCount: 0,
          paidRevenue: 0,
          orders: []
        });
      }

      const grp = groupsMap.get(dateKey)!;
      grp.orders.push(ord);
      grp.orderCount += 1;
      if (ord.paymentStatus === 'PAID') {
        grp.paidRevenue += Number(ord.total) || 0;
      }
    });

    return Array.from(groupsMap.values());
  }

  getReceiptQrCodeUrl(order: any): string {
    if (!order) return '';
    const qrPayload = JSON.stringify({
      passCode: order.passCode || order.id || '',
      queueNumber: order.queueNumber || ''
    });
    return `https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=${encodeURIComponent(qrPayload)}`;
  }

  // ==========================================
  // LOADING & CATALOG & DB-SYNCED STOCK/ORDERS
  // ==========================================
  startLoadingMessages(): void {
    let index = 0;
    this.currentLoadingMessage = this.loadingMessages[0];
    this.stopLoadingMessages();

    this.messageInterval = setInterval(() => {
      index = (index + 1) % this.loadingMessages.length;
      this.currentLoadingMessage = this.loadingMessages[index];
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 1200);
  }

  stopLoadingMessages(): void {
    if (this.messageInterval) {
      clearInterval(this.messageInterval);
      this.messageInterval = null;
    }
  }

  get filteredMenuItems(): any[] {
    if (this.selectedFilterCategory === 'ALL') {
      return this.menuItems;
    }
    return this.menuItems.filter(item => item.category === this.selectedFilterCategory);
  }

  get upcomingOrders(): any[] {
    return this.orders.filter(ord => {
      const isCompleted =
        String(ord.orderStatus || '').toLowerCase().includes('completed') ||
        String(ord.orderStatus || '').toLowerCase().includes('claimed');
      return !isCompleted && ord.paymentStatus !== 'PAID';
    });
  }

  get pendingInProgressOrders(): any[] {
    return this.orders.filter(ord => {
      const isCompleted =
        String(ord.orderStatus || '').toLowerCase().includes('completed') ||
        String(ord.orderStatus || '').toLowerCase().includes('claimed');
      return !isCompleted && ord.paymentStatus === 'PAID';
    });
  }

  get allCompletedOrders(): any[] {
    return this.orders.filter(
      ord =>
        String(ord.orderStatus || '').toLowerCase().includes('completed') ||
        String(ord.orderStatus || '').toLowerCase().includes('claimed')
    );
  }

  get completedMonthTabs(): { key: string; label: string; count: number }[] {
    const map = new Map<string, { key: string; label: string; count: number }>();
    this.allCompletedOrders.forEach(ord => {
      const dt = ord.rawDate instanceof Date && !isNaN(ord.rawDate.getTime()) ? ord.rawDate : new Date();
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const label = dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { key, label, count: 1 });
      }
    });
    return Array.from(map.values());
  }

  get groupedCompletedOrders(): CompletedOrderDateGroup[] {
    const filtered =
      this.selectedCompletedMonthFilter === 'ALL'
        ? this.allCompletedOrders
        : this.allCompletedOrders.filter(ord => ord.monthKey === this.selectedCompletedMonthFilter);

    const monthTotals = new Map<string, { count: number; revenue: number }>();
    filtered.forEach(ord => {
      const current = monthTotals.get(ord.monthKey) || { count: 0, revenue: 0 };
      current.count += 1;
      current.revenue += Number(ord.total) || 0;
      monthTotals.set(ord.monthKey, current);
    });

    const groupsMap = new Map<string, CompletedOrderDateGroup>();
    filtered.forEach(ord => {
      const mInfo = monthTotals.get(ord.monthKey) || { count: 0, revenue: 0 };
      if (!groupsMap.has(ord.dateKey)) {
        groupsMap.set(ord.dateKey, {
          monthKey: ord.monthKey,
          monthLabel: ord.monthLabel,
          monthOrderCount: mInfo.count,
          monthRevenue: mInfo.revenue,
          dateKey: ord.dateKey,
          dateLabel: ord.dateLabel,
          completedCount: 0,
          dateRevenue: 0,
          orders: []
        });
      }
      const grp = groupsMap.get(ord.dateKey)!;
      grp.orders.push(ord);
      grp.completedCount += 1;
      grp.dateRevenue += Number(ord.total) || 0;
    });

    return Array.from(groupsMap.values());
  }

  showAlert(message: string): void {
    this.customAlertMessage = message;
    this.showCustomAlert = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeCustomAlert(): void {
    this.showCustomAlert = false;
    this.customAlertMessage = '';
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  loadAdminData(): void {
    this.isLoading = true;
    this.startLoadingMessages();
    this.fetchCatalog();
    this.fetchOrders();
    this.fetchUsers();

    setTimeout(() => {
      this.isLoading = false;
      this.stopLoadingMessages();
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 1500);
  }

  fetchCatalog(): void {
    this.apiService.getMenuItems().subscribe({
      next: (data) => {
        this.menuItems = Array.isArray(data) ? data : [];
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        this.menuItems = [
          { id: 1, name: 'Big Mc Burger', category: 'burgers & sandwiches', price: 179, stock: 45, status: 'Available', image_url: '' },
          { id: 2, name: 'Cheeseburger Deluxe', category: 'burgers & sandwiches', price: 119, stock: 6, status: 'Low Stock', image_url: '' },
          { id: 3, name: 'Crispy Fries (Large)', category: 'fries & sides', price: 75, stock: 0, status: 'Out of Stock', image_url: '' }
        ];
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  private parseOrderItems(rawItems: any): any[] {
    let parsed = rawItems;
    if (typeof rawItems === 'string') {
      try {
        parsed = JSON.parse(rawItems);
      } catch {
        parsed = [];
      }
    }
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item: any) => {
      const price = Number(item.price) || 0;
      const quantity = Number(item.quantity) || 1;
      const subtotal = item.subtotal !== undefined ? Number(item.subtotal) : price * quantity;
      return {
        id: item.id,
        name: item.name || 'Menu Item',
        price,
        quantity,
        subtotal
      };
    });
  }

  private normalizeOrder(ord: any) {
    const items = this.parseOrderItems(ord.items ?? ord.items_json);
    const computedItemsTotal = items.reduce((sum: number, line: any) => sum + (Number(line.subtotal) || 0), 0);
    const total = Number(ord.total) || computedItemsTotal;
    const discountAmount = Number(ord.discount_amount ?? ord.discountAmount) || 0;
    const subtotal = Number(ord.subtotal) || total + discountAmount;

    const rawDate = ord.created_at ? new Date(ord.created_at) : (ord.createdAt ? new Date(ord.createdAt) : new Date());
    const validDate = !isNaN(rawDate.getTime()) ? rawDate : new Date();
    const shortTime = validDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    const monthKey = `${validDate.getFullYear()}-${String(validDate.getMonth() + 1).padStart(2, '0')}`;
    const monthLabel = validDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const dateKey = `${monthKey}-${String(validDate.getDate()).padStart(2, '0')}`;
    const dateLabel = validDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    const diningType =
      ord.dining_type ||
      ord.diningType ||
      ord.order_type ||
      ord.orderType ||
      ord.dining ||
      'Dine-In';

    return {
      id: ord.pass_code || ord.passCode || ord.id,
      passCode: ord.pass_code || ord.passCode || ord.id,
      queueNumber: ord.queue_number || ord.queueNumber || '#000',
      customerId: ord.customer_id ?? ord.customerId ?? null,
      customerEmail: ord.customer_email ?? ord.customerEmail ?? null,
      customer: ord.customer_name || ord.customerName || ord.customer || 'Walk-In Customer',
      dining: diningType,
      items,
      subtotal,
      discountAmount,
      total,
      paymentMethod: ord.payment_method || ord.paymentMethod || 'cash',
      paymentStatus: String(ord.payment_status || ord.paymentStatus || 'UNPAID').toUpperCase(),
      paymentReference: ord.payment_reference || ord.paymentReference || null,
      orderStatus: ord.order_status || ord.orderStatus || ord.fulfillment || 'Awaiting Counter Payment',
      rawDate: validDate,
      shortTime,
      monthKey,
      monthLabel,
      dateKey,
      dateLabel,
      createdAt: ord.created_at ? validDate.toLocaleString() : (ord.createdAt || 'Just now')
    };
  }

  private updateSalesStats(): void {
    const totalOrders = this.orders.length;
    const totalRevenue = this.orders
      .filter(o => o.paymentStatus === 'PAID')
      .reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    const pendingOrders = this.orders.filter(
      o => !String(o.orderStatus || '').toLowerCase().includes('completed') &&
           !String(o.orderStatus || '').toLowerCase().includes('claimed')
    ).length;

    this.salesStats = {
      totalRevenue,
      totalOrders,
      pendingOrders
    };
  }

  fetchOrders(showToast: boolean = false): void {
    this.apiService.getOrders({ role: 'admin' }).subscribe({
      next: (data: any) => {
        const list = Array.isArray(data) ? data : (data?.orders || data?.data || []);
        this.orders = list.map((ord: any) => this.normalizeOrder(ord));
        this.updateSalesStats();
        this.applyDailyOrderPoints(false);
        if (this.selectedCustomerForHistory) {
          this.refreshCustomerOrdersList(this.selectedCustomerForHistory);
        }
        if (showToast) {
          this.showAlert('Orders refreshed from database!');
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        const localPasses = JSON.parse(localStorage.getItem('mrHungryQrPasses') || '[]');
        this.orders = localPasses.map((p: any) => this.normalizeOrder(p));
        this.updateSalesStats();
        this.applyDailyOrderPoints(false);
        if (this.selectedCustomerForHistory) {
          this.refreshCustomerOrdersList(this.selectedCustomerForHistory);
        }
        if (showToast) {
          this.showAlert('Loaded local orders.');
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  fetchUsers(showToast: boolean = false): void {
    this.apiService.getUsers().subscribe({
      next: (data: any) => {
        const list = Array.isArray(data) ? data : (data?.users || data?.data || []);
        this.customers = list.map((u: any) => ({
          id: u.id,
          name: u.name || u.username || 'User',
          email: u.email || '',
          role: String(u.role || 'customer').toLowerCase(),
          status: u.status || 'Active'
        }));
        this.refreshCustomerLoyaltyRecords(true);
        if (showToast) {
          this.showAlert('Accounts refreshed from MySQL!');
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Failed to fetch users from MySQL:', err);
        this.customers = [];
        this.refreshCustomerLoyaltyRecords(true);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  confirmCashPayment(order: any): void {
    if (!order?.passCode) return;

    const updatedStatus = 'Paid • Cooking Now';
    this.apiService
      .updateOrderStatus(order.passCode, {
        payment_status: 'PAID',
        order_status: updatedStatus,
        estimated_pickup_minutes: 12
      })
      .subscribe({
        next: () => {
          order.paymentStatus = 'PAID';
          order.orderStatus = updatedStatus;
          this.updateSalesStats();
          this.applyDailyOrderPoints(true);
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Payment confirmed & synced for ${order.passCode}.`);
        },
        error: () => {
          order.paymentStatus = 'PAID';
          order.orderStatus = updatedStatus;
          this.updateSalesStats();
          this.applyDailyOrderPoints(true);
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Updated ${order.passCode} locally (check backend connection).`);
        }
      });
  }

  markOrderReady(order: any): void {
    if (!order) return;
    const updatedStatus = 'Ready for Pickup';
    if (order?.passCode) {
      this.apiService.updateOrderStatus(order.passCode, { order_status: updatedStatus }).subscribe({
        next: () => {
          order.orderStatus = updatedStatus;
          this.updateSalesStats();
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Order ${order.passCode} marked Ready & synced to Staff.`);
        },
        error: () => {
          order.orderStatus = updatedStatus;
          this.updateSalesStats();
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Order ${order.passCode} marked Ready.`);
        }
      });
    } else {
      order.orderStatus = updatedStatus;
      this.updateSalesStats();
    }
  }

  fulfillOrder(order: any): void {
    const updatedStatus = 'Completed / Claimed';
    if (order?.passCode) {
      this.apiService.updateOrderStatus(order.passCode, { order_status: updatedStatus }).subscribe({
        next: () => {
          order.orderStatus = updatedStatus;
          this.updateSalesStats();
          this.applyDailyOrderPoints(true);
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Order ${order.passCode} completed & synced to Staff.`);
        },
        error: () => {
          order.orderStatus = updatedStatus;
          this.updateSalesStats();
          this.applyDailyOrderPoints(true);
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Order ${order.passCode} marked completed.`);
        }
      });
    } else {
      order.orderStatus = updatedStatus;
      this.updateSalesStats();
    }
  }

  onFileSelected(event: any): void {
    const file: File = event.target.files?.[0];
    if (file) {
      this.selectedFile = file;
      this.selectedFileName = file.name;
      const reader = new FileReader();
      reader.onload = () => {
        this.imagePreview = reader.result;
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      };
      reader.readAsDataURL(file);
    }
  }

  startEdit(item: any): void {
    this.editingId = item.id;
    this.newItem = {
      name: item.name,
      category: item.category || 'burgers & sandwiches',
      description: item.description || '',
      price: item.price,
      stock: item.stock !== undefined ? item.stock : 50,
      image_url: item.image_url || ''
    };
    this.imagePreview = item.image_url || null;
    this.selectedFile = null;
    this.selectedFileName = item.image_url ? 'Current catalog image' : 'No image attached';
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  saveMenuItem(): void {
    if (!this.newItem.name || this.newItem.name.trim() === '') {
      this.showAlert('Please enter an item name before saving.');
      return;
    }
    if (this.newItem.price === null || this.newItem.price === undefined || String(this.newItem.price).trim() === '') {
      this.showAlert('Please enter a valid price for the item.');
      return;
    }

    const formData = new FormData();
    formData.append('name', this.newItem.name);
    formData.append('category', this.newItem.category);
    formData.append('price', String(this.newItem.price));
    formData.append('stock', String(this.newItem.stock ?? 50));

    if (this.newItem.description) {
      formData.append('description', this.newItem.description);
    }
    if (this.selectedFile) {
      formData.append('image', this.selectedFile);
    } else if (this.newItem.image_url) {
      formData.append('image_url', this.newItem.image_url);
      formData.append('existing_image_url', this.newItem.image_url);
    }

    if (this.editingId) {
      this.apiService.updateMenuItem(this.editingId, formData).subscribe({
        next: () => {
          this.showAlert('Menu item & image updated in database!');
          this.resetForm();
          this.fetchCatalog();
          this.broadcastSync('CATALOG_UPDATED');
        },
        error: (err) => {
          console.error('Error updating item:', err);
          this.showAlert('Failed to update item in database.');
        }
      });
    } else {
      this.apiService.addMenuItem(formData).subscribe({
        next: () => {
          this.showAlert('Menu item saved to MySQL database!');
          this.resetForm();
          this.fetchCatalog();
          this.broadcastSync('CATALOG_UPDATED');
        },
        error: (err) => {
          console.error('Error saving to database:', err);
          this.showAlert('Failed to save item to database.');
        }
      });
    }
  }

  resetForm(): void {
    this.editingId = null;
    this.selectedFile = null;
    this.newItem = {
      name: '',
      category: 'burgers & sandwiches',
      description: '',
      price: null,
      stock: 50,
      image_url: ''
    };
    this.imagePreview = null;
    this.selectedFileName = '';
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  deleteMenuItem(id: number): void {
    this.itemToDeleteId = id;
    this.showDeleteConfirmModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  confirmDelete(): void {
    if (this.itemToDeleteId !== null) {
      const idToDelete = this.itemToDeleteId;
      this.closeDeleteConfirm();

      this.apiService.deleteMenuItem(idToDelete).subscribe({
        next: () => {
          this.menuItems = this.menuItems.filter(item => item.id !== idToDelete);
          this.broadcastSync('CATALOG_UPDATED');
          this.showAlert('Menu item deleted from catalog!');
        },
        error: (err) => {
          console.error('Failed to delete item from database:', err);
          this.showAlert('Failed to delete menu item from database.');
        }
      });
    }
  }

  closeDeleteConfirm(): void {
    this.showDeleteConfirmModal = false;
    this.itemToDeleteId = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  getRestockAmount(itemId: number): number {
    return this.restockAmounts[itemId] ?? 10;
  }

  setRestockAmount(itemId: number, value: number | string): void {
    this.restockAmounts[itemId] = Math.max(1, Number(value) || 1);
  }

  applyRestock(item: any): void {
    const amount = this.getRestockAmount(item.id);
    this.updateStock(item, amount);
  }

  updateStock(item: any, amount: number): void {
    const prevStock = Number(item.stock) || 0;
    const prevStatus = item.status;
    const nextStock = Math.max(0, prevStock + amount);
    const nextStatus = nextStock === 0 ? 'Out of Stock' : nextStock < 10 ? 'Low Stock' : 'Available';

    item.stock = nextStock;
    item.status = nextStatus;
    this.cdr.markForCheck();
    this.cdr.detectChanges();

    this.apiService.updateMenuStock(item.id, nextStock).subscribe({
      next: () => {
        this.broadcastSync('STOCK_UPDATED');
      },
      error: (err: any) => {
        console.error('Failed to sync stock to database:', err);
        item.stock = prevStock;
        item.status = prevStatus;
        this.showAlert(`Could not save stock for ${item.name} to database.`);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  openRoleModal(user: any): void {
    if (!user?.id) return;
    this.selectedUserForRole = user;
    const currentRole = String(user.role || 'customer').toLowerCase();
    this.pendingRole =
      currentRole === 'admin' || currentRole === 'staff' || currentRole === 'customer'
        ? currentRole
        : 'customer';
    this.showRoleModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeRoleModal(): void {
    this.showRoleModal = false;
    this.selectedUserForRole = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  saveUserRole(): void {
    const user = this.selectedUserForRole;
    if (!user?.id) return;

    const previousRole: UserRoleOption =
      user.role === 'admin' || user.role === 'staff' || user.role === 'customer'
        ? user.role
        : 'customer';
    const targetRole: UserRoleOption = this.pendingRole;

    user.role = targetRole;
    if (this.selectedCustomerForHistory && String(this.selectedCustomerForHistory.id) === String(user.id)) {
      this.selectedCustomerForHistory.role = targetRole;
    }

    this.closeRoleModal();
    this.refreshCustomerLoyaltyRecords(true);
    this.showAlert(`Updated ${user.name}'s role to ${targetRole.toUpperCase()}.`);

    this.apiService.updateUserRole(user.id, targetRole).subscribe({
      next: () => {
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error updating role:', err);
        user.role = previousRole;
        if (this.selectedCustomerForHistory && String(this.selectedCustomerForHistory.id) === String(user.id)) {
          this.selectedCustomerForHistory.role = previousRole;
        }
        this.refreshCustomerLoyaltyRecords(true);
        this.showAlert('Failed to update role in MySQL. Reverted role change.');
      }
    });
  }

  private refreshCustomerOrdersList(customer: any): void {
    const custId = customer?.id !== undefined && customer?.id !== null ? String(customer.id).trim() : '';
    const custEmail = customer?.email ? String(customer.email).toLowerCase().trim() : '';
    const custName = customer?.name ? String(customer.name).toLowerCase().trim() : '';

    this.customerOrders = this.orders.filter((ord: any) => {
      const ordId = ord.customerId !== undefined && ord.customerId !== null ? String(ord.customerId).trim() : '';
      const ordEmail = ord.customerEmail ? String(ord.customerEmail).toLowerCase().trim() : '';
      const ordName = String(ord.customer || '').toLowerCase().trim();

      if (custId && ordId && custId === ordId) return true;
      if (custEmail && ordEmail && custEmail === ordEmail) return true;
      if (custName && ordName && custName === ordName) return true;
      return false;
    });
  }

  openCustomerOrderHistory(customer: any): void {
    this.selectedCustomerForHistory = customer;
    this.refreshCustomerOrdersList(customer);
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeCustomerOrderHistory(): void {
    this.selectedCustomerForHistory = null;
    this.customerOrders = [];
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  openOrderReceipt(order: any): void {
    if (!order) return;
    this.selectedOrderReceipt = order;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeOrderReceipt(): void {
    this.selectedOrderReceipt = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  printOrderReceipt(): void {
    window.print();
  }
}