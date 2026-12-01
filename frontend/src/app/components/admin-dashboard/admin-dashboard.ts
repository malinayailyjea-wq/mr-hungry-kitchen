import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink, Router } from '@angular/router';
import { ApiService } from '../../services/api.service';

export type UserRoleOption = 'admin' | 'staff' | 'customer';
export type AccountFilterTab = 'admin' | 'staff' | 'customer' | 'all';
export type AdminTabType =
  | 'catalog'
  | 'inventory'
  | 'orders'
  | 'customers'
  | 'loyalty'
  | 'reports'
  | 'activity';

export type ActivityLogCategory = 'admin_action' | 'staff_action' | 'new_customer' | 'security_silent';
export type ActivityLogFilter = 'all' | 'admin_action' | 'staff_action' | 'new_customer' | 'security_silent';

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  category: ActivityLogCategory;
  actor: string;
  actorRole: string;
  action: string;
  email: string;
  targetMasked: string;
  details: string;
  silentOnly?: boolean;
}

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
const ACTIVITY_LOG_STORAGE_KEY = 'mrHungryAdminActivityLogs';
const SEEN_CUSTOMERS_STORAGE_KEY = 'mrHungryKnownCustomers';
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
  isMainAdmin: boolean = false;
  currentUser: any = null;

  targetColumnLabel: string = 'Email';

  private syncChannel: BroadcastChannel | null = null;
  private pollTimer: any = null;

  loadingMessages: string[] = [
    'Synchronizing D1 catalog & pricing...',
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

  // Tab Search & Filter States
  catalogSearchQuery: string = '';
  selectedFilterCategory: string = 'ALL';
  inventorySearchQuery: string = '';
  ordersSearchQuery: string = '';
  selectedCompletedMonthFilter: string = 'ALL';
  accountsSearchQuery: string = '';
  selectedAccountFilter: AccountFilterTab = 'admin';
  activitySearchQuery: string = '';

  activityLogs: ActivityLogEntry[] = [];
  selectedActivityFilter: ActivityLogFilter = 'all';
  showSilentSecurityLogs: boolean = false;
  private knownCustomerEmails: Set<string> = new Set<string>();
  private d1LoyaltyMap: Map<string, number> = new Map<string, number>();

  userToDelete: any = null;
  showDeleteAccountModal: boolean = false;

  // Cancel Order Modal state (Admin)
  orderToCancel: any = null;
  showCancelOrderModal: boolean = false;
  cancelOrderReason: string = '';
  cancellingOrder: boolean = false;

  // Void Order / Item-Level Void Modal state (Admin)
  orderToVoid: any = null;
  showVoidOrderModal: boolean = false;
  voidDraftItems: { id?: any; name: string; price: number; originalQty: number; remainingQty: number; note: string }[] = [];
  voidOrderReason: string = '';
  voidingOrder: boolean = false;

  // Edit Order Modal state (Admin)
  orderToEdit: any = null;
  showEditOrderModal: boolean = false;
  editOrderItems: { id?: any; name: string; price: number; quantity: number; subtotal: number; note: string }[] = [];
  editOrderCustomerNote: string = '';
  editOrderNewItemId: number | null = null;
  savingEditedOrder: boolean = false;

  menuItems: any[] = [];
  customers: any[] = [];
  orders: any[] = [];
  salesStats = { totalRevenue: 0, totalOrders: 0, pendingOrders: 0 };

  restockAmounts: Record<number, number> = {};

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

  showRoleModal: boolean = false;
  selectedUserForRole: any = null;
  pendingRole: UserRoleOption = 'admin';

  selectedCustomerForHistory: any = null;
  customerOrders: any[] = [];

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
        const role = String(user?.role || '').toLowerCase().trim();
        this.isAdminUser =
          role === 'admin' ||
          role === 'master_admin' ||
          role === 'main_admin' ||
          role === 'staff';
        this.isMainAdmin =
          Boolean(user?.isMainAdmin) ||
          Boolean(user?.is_main_admin) ||
          role === 'master_admin' ||
          role === 'main_admin' ||
          role === 'admin';
      } catch {
        this.currentUser = null;
        this.isAdminUser = false;
        this.isMainAdmin = false;
      }
    }

    this.loadKnownCustomers();
    this.loadActivityLogs();

    const currentCategory = this.getCurrentOperatorCategory();
    this.recordActivityLog({
      category: currentCategory,
      action: 'Logged in',
      email: this.currentUser?.email || this.currentUser?.name || 'Operator',
      details: `Logged into ${currentCategory === 'staff_action' ? 'Staff' : 'Admin'} Dashboard`
    });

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

  // ==========================================
  // EMAIL CENSORING (CUSTOMERS ONLY)
  // ==========================================
  maskCustomerEmail(raw?: string | null): string {
    const val = String(raw || '').trim();
    if (!val) return '-';
    const atIndex = val.indexOf('@');
    if (atIndex === -1) return val;

    const localPart = val.slice(0, atIndex);
    const domainPart = val.slice(atIndex);
    const visiblePrefix = localPart.slice(0, Math.min(2, localPart.length));
    return `${visiblePrefix}****${domainPart}`;
  }

  displayUserEmail(user: any): string {
    if (!user?.email) return '-';
    const role = String(user.role || 'customer').toLowerCase().trim();
    if (role === 'admin' || role === 'staff' || role === 'master_admin' || role === 'main_admin') {
      return user.email;
    }
    return this.maskCustomerEmail(user.email);
  }

  private isStaffOrAdminEmail(email?: string | null): boolean {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return false;
    return this.customers.some(u => {
      const r = String(u.role || 'customer').toLowerCase().trim();
      return (r === 'admin' || r === 'staff') && String(u.email || '').trim().toLowerCase() === clean;
    });
  }

  displayOrderEmail(email?: string | null): string {
    const clean = String(email || '').trim();
    if (!clean) return '-';
    if (this.isStaffOrAdminEmail(clean)) {
      return clean;
    }
    return this.maskCustomerEmail(clean);
  }

  // ==========================================
  // ACTIVITY LOG (D1 SYNCED) & NEW-CUSTOMER TRACKING
  // ==========================================
  private getCurrentOperatorCategory(): 'admin_action' | 'staff_action' {
    const role = String(this.currentUser?.role || '').toLowerCase().trim();
    return role === 'staff' ? 'staff_action' : 'admin_action';
  }

  private getCurrentActorRoleLabel(): string {
    const role = String(this.currentUser?.role || 'admin').toUpperCase().trim();
    return role === 'STAFF' ? 'STAFF' : 'ADMIN';
  }

  private formatEmailField(raw?: string): string {
    const val = String(raw || '').trim();
    return val || '-';
  }

  private formatEmailForActivity(raw?: string, category?: ActivityLogCategory, actorRole?: string): string {
    const val = this.formatEmailField(raw);
    if (val === '-') return '-';

    const roleUpper = String(actorRole || '').toUpperCase().trim();
    const isCustomerTarget =
      category === 'new_customer' ||
      roleUpper === 'CUSTOMER';

    if (isCustomerTarget && val.includes('@')) {
      return this.maskCustomerEmail(val);
    }
    return val;
  }

  private normalizeActivityActionLabel(rawAction?: string): string {
    const act = String(rawAction || 'Action').trim();
    const lower = act.toLowerCase();
    if (lower === 'session started') {
      return 'Logged in';
    }
    if (lower === 'session ended' || lower === 'logged out') {
      return 'Logged out';
    }
    return act;
  }

  private loadKnownCustomers(): void {
    try {
      const raw = localStorage.getItem(SEEN_CUSTOMERS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        this.knownCustomerEmails = new Set(
          parsed.map((e: unknown) => String(e || '').trim().toLowerCase()).filter(Boolean)
        );
      }
    } catch {
      this.knownCustomerEmails = new Set<string>();
    }
  }

  private persistKnownCustomers(): void {
    try {
      localStorage.setItem(
        SEEN_CUSTOMERS_STORAGE_KEY,
        JSON.stringify(Array.from(this.knownCustomerEmails))
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  recordNewCustomerIfNotSeen(
    emailOrIdentifier?: string | null,
    customerName?: string,
    reason: 'new_account' | 'new_to_store' = 'new_to_store'
  ): void {
    const cleanKey = String(emailOrIdentifier || '').trim().toLowerCase();
    if (!cleanKey) return;

    if (this.knownCustomerEmails.has(cleanKey)) {
      return;
    }

    this.knownCustomerEmails.add(cleanKey);
    this.persistKnownCustomers();

    const displayName = String(customerName || cleanKey.split('@')[0] || 'Customer').trim();
    const actionLabel =
      reason === 'new_account' ? 'New Customer Account' : 'New Customer to Store';
    const detailText =
      reason === 'new_account'
        ? `Created a new customer account (${displayName})`
        : `New customer in store (${displayName})`;

    this.recordActivityLog({
      category: 'new_customer',
      actor: displayName,
      actorRole: 'CUSTOMER',
      action: actionLabel,
      email: this.maskCustomerEmail(cleanKey),
      details: detailText
    });
  }

  private syncNewCustomersFromUsers(): void {
    let addedAny = false;

    for (const u of this.customers) {
      const role = String(u.role || 'customer').toLowerCase().trim();
      const email = String(u.email || '').trim().toLowerCase();
      if (role === 'customer' && email && !this.knownCustomerEmails.has(email)) {
        this.knownCustomerEmails.add(email);
        addedAny = true;

        const name = u.name || email.split('@')[0] || 'Customer';
        this.recordActivityLog({
          category: 'new_customer',
          actor: name,
          actorRole: 'CUSTOMER',
          action: 'New Customer Account',
          email: this.maskCustomerEmail(email),
          details: `Created a new customer account (${name})`
        });
      }
    }

    if (addedAny) {
      this.persistKnownCustomers();
    }
  }

  private syncNewCustomersFromOrders(): void {
    let addedAny = false;

    for (const ord of this.orders) {
      const email = String(ord.customerEmail || '').trim().toLowerCase();
      if (email && !this.knownCustomerEmails.has(email)) {
        this.knownCustomerEmails.add(email);
        addedAny = true;

        const name = ord.customer || email.split('@')[0] || 'Customer';
        this.recordActivityLog({
          category: 'new_customer',
          actor: name,
          actorRole: 'CUSTOMER',
          action: 'New Customer to Store',
          email: this.maskCustomerEmail(email),
          details: `New customer in store (${name})`
        });
      }
    }

    if (addedAny) {
      this.persistKnownCustomers();
    }
  }

  private mapRawLogEntries(parsed: any[]): ActivityLogEntry[] {
    return parsed
      .filter((entry: any) => {
        const cat = String(entry?.category || '');
        const act = String(entry?.action || '').toLowerCase();
        if (cat === 'customer_milestone') return false;
        if (act.includes('order placed') || act.includes('customer order')) return false;
        return true;
      })
      .map((entry: any) => {
        const actorRole = entry.role || entry.actorRole || 'ADMIN';
        const migratedCategory: ActivityLogCategory =
          entry.category === 'staff_admin'
            ? String(actorRole).toUpperCase() === 'STAFF'
              ? 'staff_action'
              : 'admin_action'
            : entry.category || 'admin_action';

        const rawEmail = entry.email || entry.targetMasked;
        const emailVal = this.formatEmailForActivity(rawEmail, migratedCategory, actorRole);
        const normalizedAction = this.normalizeActivityActionLabel(entry.action);

        let formattedTime = entry.timestamp || entry.created_at || new Date().toLocaleString();
        if (entry.created_at && !entry.timestamp) {
          const dt = new Date(entry.created_at);
          if (!isNaN(dt.getTime())) {
            formattedTime = dt.toLocaleString();
          }
        }

        return {
          id: entry.id || `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: formattedTime,
          category: migratedCategory,
          actor: entry.actor || 'Admin',
          actorRole,
          action: normalizedAction,
          email: emailVal,
          targetMasked: emailVal,
          details: entry.details || '',
          silentOnly: Boolean(entry.silentOnly) || migratedCategory === 'security_silent'
        };
      });
  }

  loadActivityLogs(): void {
    this.apiService.getActivityLogs().subscribe({
      next: (rows: any) => {
        const list = Array.isArray(rows) ? rows : [];
        this.activityLogs = this.mapRawLogEntries(list);
        this.persistActivityLogsLocalBackup();
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        try {
          const raw = localStorage.getItem(ACTIVITY_LOG_STORAGE_KEY);
          const parsed = raw ? JSON.parse(raw) : [];
          this.activityLogs = Array.isArray(parsed) ? this.mapRawLogEntries(parsed) : [];
        } catch {
          this.activityLogs = [];
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  private persistActivityLogsLocalBackup(): void {
    try {
      localStorage.setItem(ACTIVITY_LOG_STORAGE_KEY, JSON.stringify(this.activityLogs.slice(0, 300)));
    } catch {
      // Ignore storage quota errors
    }
  }

  recordActivityLog(entry: {
    category: ActivityLogCategory;
    action: string;
    email?: string;
    targetMasked?: string;
    details: string;
    actor?: string;
    actorRole?: string;
    silentOnly?: boolean;
  }): void {
    const normalizedActionLabel = this.normalizeActivityActionLabel(entry.action);
    const normalizedAction = normalizedActionLabel.toLowerCase();
    if (
      normalizedAction.includes('order placed') ||
      normalizedAction.includes('customer order') ||
      (entry.category === 'new_customer' &&
        (normalizedAction.includes('login') ||
          normalizedAction.includes('log in') ||
          normalizedAction.includes('logout') ||
          normalizedAction.includes('log out') ||
          normalizedAction.includes('sign in') ||
          normalizedAction.includes('sign out')))
    ) {
      return;
    }

    const actorName = entry.actor || this.currentUser?.name || this.currentUser?.username || 'Admin';
    const actorRole = entry.actorRole || this.getCurrentActorRoleLabel();
    const emailValue = this.formatEmailForActivity(
      entry.email ?? entry.targetMasked,
      entry.category,
      actorRole
    );

    const optimisticLog: ActivityLogEntry = {
      id: `act-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      timestamp: new Date().toLocaleString(),
      category: entry.category,
      actor: actorName,
      actorRole,
      action: normalizedActionLabel,
      email: emailValue,
      targetMasked: emailValue,
      details: entry.details,
      silentOnly: Boolean(entry.silentOnly) || entry.category === 'security_silent'
    };

    this.activityLogs = [optimisticLog, ...this.activityLogs];
    this.persistActivityLogsLocalBackup();
    this.cdr.markForCheck();

    this.apiService
      .addActivityLog({
        category: entry.category,
        actor: actorName,
        role: actorRole,
        action: normalizedActionLabel,
        email: emailValue,
        details: entry.details
      })
      .subscribe({
        next: (saved: any) => {
          if (saved?.id) {
            optimisticLog.id = saved.id;
          }
        },
        error: (err) => {
          console.error('Failed to sync activity log to D1:', err);
        }
      });
  }

  get filteredActivityLogs(): ActivityLogEntry[] {
    const q = this.activitySearchQuery.trim().toLowerCase();
    return this.activityLogs.filter(log => {
      if ((log.category as string) === 'customer_milestone') {
        return false;
      }
      if (log.silentOnly && !this.showSilentSecurityLogs) {
        return false;
      }
      const matchesTab =
        this.selectedActivityFilter === 'all'
          ? !log.silentOnly || this.showSilentSecurityLogs
          : this.selectedActivityFilter === 'security_silent'
            ? log.category === 'security_silent'
            : log.category === this.selectedActivityFilter && !log.silentOnly;

      if (!matchesTab) return false;
      if (!q) return true;

      return (
        String(log.actor || '').toLowerCase().includes(q) ||
        String(log.action || '').toLowerCase().includes(q) ||
        String(log.email || '').toLowerCase().includes(q) ||
        String(log.details || '').toLowerCase().includes(q) ||
        String(log.timestamp || '').toLowerCase().includes(q)
      );
    });
  }

  clearActivityLogs(): void {
    this.activityLogs = [];
    localStorage.removeItem(ACTIVITY_LOG_STORAGE_KEY);
    this.apiService.clearActivityLogs().subscribe({
      next: () => {
        this.showAlert('Activity log cleared across all devices.');
      },
      error: () => {
        this.showAlert('Activity log cleared locally (check D1 connection).');
      }
    });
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
      } else if (this.activeTab === 'activity') {
        this.loadActivityLogs();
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
    this.recordActivityLog({
      category: this.getCurrentOperatorCategory(),
      action: 'Logged out',
      email: this.currentUser?.email || this.currentUser?.name || 'Operator',
      details: 'Signed out of dashboard'
    });
    localStorage.removeItem('currentUser');
    this.currentUser = null;
    this.isAdminUser = false;
    this.isMainAdmin = false;
    this.router.navigate(['/login']);
  }

  // ==========================================
  // SEPARATED ACCOUNTS (ADMIN / STAFF / CUSTOMER) + SEARCH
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
    const baseList =
      this.selectedAccountFilter === 'admin'
        ? this.adminAccounts
        : this.selectedAccountFilter === 'staff'
          ? this.staffAccounts
          : this.selectedAccountFilter === 'customer'
            ? this.customerAccounts
            : [...this.adminAccounts, ...this.staffAccounts, ...this.customerAccounts];

    const q = this.accountsSearchQuery.trim().toLowerCase();
    if (!q) return baseList;

    return baseList.filter(u =>
      String(u.name || '').toLowerCase().includes(q) ||
      String(u.email || '').toLowerCase().includes(q) ||
      String(u.role || '').toLowerCase().includes(q) ||
      String(u.status || '').toLowerCase().includes(q)
    );
  }

  promptDeleteAccount(user: any): void {
    if (!this.isMainAdmin) {
      this.showAlert('Only a main Admin can delete accounts.');
      return;
    }
    if (!user) return;
    this.userToDelete = user;
    this.showDeleteAccountModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeDeleteAccountModal(): void {
    this.showDeleteAccountModal = false;
    this.userToDelete = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  confirmDeleteAccount(): void {
    if (!this.isMainAdmin) {
      this.closeDeleteAccountModal();
      this.showAlert('Only a main Admin can delete accounts.');
      return;
    }
    if (!this.userToDelete) return;

    const target = this.userToDelete;
    const targetRole = String(target.role || 'customer').toUpperCase();
    const rawIdentifier = this.formatEmailField(target.email || target.name || target.id);
    const logEmail =
      targetRole === 'CUSTOMER' && rawIdentifier.includes('@')
        ? this.maskCustomerEmail(rawIdentifier)
        : rawIdentifier;

    this.closeDeleteAccountModal();

    this.apiService.deleteUser(target.id).subscribe({
      next: () => {
        this.customers = this.customers.filter(
          u => String(u.id ?? u.email) !== String(target.id ?? target.email)
        );

        if (this.selectedCustomerForHistory && String(this.selectedCustomerForHistory.id) === String(target.id)) {
          this.closeCustomerOrderHistory();
        }

        this.recordActivityLog({
          category: this.getCurrentOperatorCategory(),
          action: 'Account Deleted',
          email: logEmail,
          details: `Deleted ${targetRole} account (${logEmail})`
        });

        this.refreshCustomerLoyaltyRecords(false);
        this.showAlert(`Account '${target.name || logEmail}' permanently deleted from database.`);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Failed to delete user from D1:', err);
        this.showAlert(`Failed to delete '${target.name || logEmail}' from database.`);
      }
    });
  }

  // ==========================================
  // LOYALTY CARD, DAILY ORDER POINTS & D1 SYNC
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
    this.syncLoyaltyFromD1(true);
  }

  private syncLoyaltyFromD1(syncDailyOrders: boolean = false): void {
    this.apiService.getLoyaltyPoints().subscribe({
      next: (rows: any) => {
        const list = Array.isArray(rows) ? rows : [];
        this.d1LoyaltyMap.clear();
        list.forEach((r: any) => {
          if (r.customerId !== undefined && r.customerId !== null) {
            this.d1LoyaltyMap.set(`id:${r.customerId}`, Number(r.points) || 0);
          }
          if (r.customerEmail) {
            this.d1LoyaltyMap.set(`email:${String(r.customerEmail).toLowerCase().trim()}`, Number(r.points) || 0);
          }
        });
        this.refreshCustomerLoyaltyRecords(syncDailyOrders);
      },
      error: () => {
        this.refreshCustomerLoyaltyRecords(syncDailyOrders);
      }
    });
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
    const todaysOrders = this.orders.filter(ord => ord.dateKey === todayKey && !ord.isCancelled && !ord.isVoided);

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

      const customerId = fallbackUser?.id ?? parsed.customerId ?? null;
      const customerEmail = String(fallbackUser?.email || parsed.customerEmail || '').toLowerCase().trim();

      let syncedPoints: number | undefined = undefined;
      if (customerId !== null && this.d1LoyaltyMap.has(`id:${customerId}`)) {
        syncedPoints = this.d1LoyaltyMap.get(`id:${customerId}`);
      } else if (customerEmail && this.d1LoyaltyMap.has(`email:${customerEmail}`)) {
        syncedPoints = this.d1LoyaltyMap.get(`email:${customerEmail}`);
      }

      const stamps = Math.max(0, Number(parsed.stamps) || 0);
      const localPoints = Math.max(0, Number(parsed.points) ?? stamps * (this.loyaltyConfig.pointsPerOrder || 10));
      const points = syncedPoints !== undefined ? syncedPoints : localPoints;
      const selectedReward = parsed.selectedReward || defaultReward;

      const rawKeyName = key.replace('mrHungryLoyalty_', '');
      const fallbackName =
        fallbackUser?.name ||
        fallbackUser?.username ||
        (rawKeyName.includes('@') ? this.maskCustomerEmail(rawKeyName) : rawKeyName);

      const record: CustomerLoyaltyRecord = {
        storageKey: key,
        customerId,
        customerName: fallbackName,
        customerEmail,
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
      this.persistCustomerLoyaltyRecord(record, false);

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

  private persistCustomerLoyaltyRecord(rec: CustomerLoyaltyRecord, pushToD1: boolean = true): void {
    const goal = Math.max(1, Number(this.loyaltyConfig.goalStamps) || 10);
    const qualified = this.getQualifiedReward(rec.points);
    const unlockedByStamps = (Number(rec.stamps) || 0) >= goal;
    const cleanPoints = Math.max(0, Number(rec.points) || 0);

    localStorage.setItem(
      rec.storageKey,
      JSON.stringify({
        customerId: rec.customerId,
        customerEmail: rec.customerEmail,
        stamps: Math.max(0, Number(rec.stamps) || 0),
        points: cleanPoints,
        goal,
        rewardUnlocked: Boolean(qualified || unlockedByStamps || rec.rewardUnlocked),
        earnedReward: qualified ? qualified.label : (rec.earnedReward || null),
        selectedReward: qualified ? qualified.label : (rec.selectedReward || (this.loyaltyConfig.rewards[0]?.label || 'Free Drink')),
        awardedOrderIds: rec.awardedOrderIds || [],
        lastOrderDateKey: rec.lastOrderDateKey || null
      })
    );

    if (pushToD1 && rec.customerId !== null && rec.customerEmail) {
      const numericId = Number(rec.customerId);
      if (!Number.isNaN(numericId)) {
        this.d1LoyaltyMap.set(`id:${numericId}`, cleanPoints);
        this.d1LoyaltyMap.set(`email:${rec.customerEmail.toLowerCase().trim()}`, cleanPoints);
        this.apiService
          .saveLoyaltyPoints({
            customerId: numericId,
            customerEmail: rec.customerEmail,
            points: cleanPoints
          })
          .subscribe({ error: () => {} });
      }
    }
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

    this.persistCustomerLoyaltyRecord(rec, true);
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
    this.persistCustomerLoyaltyRecord(rec, true);
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  adjustCustomerStamps(rec: CustomerLoyaltyRecord, deltaStamps: number): void {
    rec.editStamps = Math.max(0, (Number(rec.editStamps) || 0) + deltaStamps);
    rec.stamps = rec.editStamps;
    this.persistCustomerLoyaltyRecord(rec, true);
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
    if (target.customerId !== null && target.customerEmail) {
      const numericId = Number(target.customerId);
      if (!Number.isNaN(numericId)) {
        this.apiService
          .saveLoyaltyPoints({
            customerId: numericId,
            customerEmail: target.customerEmail,
            points: 0
          })
          .subscribe({ error: () => {} });
      }
    }
    this.syncLoyaltyFromD1(true);
    this.showAlert(`Removed loyalty record for ${target.customerName}.`);
  }

  // ==========================================
  // REVENUE GRAPH DATA (BESIDE ACTIVE QUEUE IN REPORTS)
  // ==========================================
  get revenueChartPoints(): RevenueChartPoint[] {
    const paidOrders = this.orders.filter(o => o.paymentStatus === 'PAID' && !o.isCancelled && !o.isVoided);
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
      if (ord.paymentStatus === 'PAID' && !ord.isCancelled && !ord.isVoided) {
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
  // LOADING, CATALOG, INVENTORY & ORDER SEARCH FILTERS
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
    const q = this.catalogSearchQuery.trim().toLowerCase();
    return this.menuItems.filter(item => {
      const matchesCat =
        this.selectedFilterCategory === 'ALL' || item.category === this.selectedFilterCategory;
      const matchesQuery =
        !q ||
        String(item.name || '').toLowerCase().includes(q) ||
        String(item.category || '').toLowerCase().includes(q) ||
        String(item.description || '').toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }

  get filteredInventoryItems(): any[] {
    const q = this.inventorySearchQuery.trim().toLowerCase();
    if (!q) return this.menuItems;
    return this.menuItems.filter(item =>
      String(item.name || '').toLowerCase().includes(q) ||
      String(item.category || '').toLowerCase().includes(q)
    );
  }

  private matchesOrderSearch(ord: any): boolean {
    const q = this.ordersSearchQuery.trim().toLowerCase();
    if (!q) return true;
    const itemNames = Array.isArray(ord.items)
      ? ord.items.map((i: any) => `${i.name || ''} ${i.note || ''}`).join(' ').toLowerCase()
      : '';
    return (
      String(ord.passCode || '').toLowerCase().includes(q) ||
      String(ord.queueNumber || '').toLowerCase().includes(q) ||
      String(ord.customer || '').toLowerCase().includes(q) ||
      String(ord.customerEmail || '').toLowerCase().includes(q) ||
      String(ord.customerNote || '').toLowerCase().includes(q) ||
      String(ord.paymentMethod || '').toLowerCase().includes(q) ||
      String(ord.orderStatus || '').toLowerCase().includes(q) ||
      itemNames.includes(q)
    );
  }

  get upcomingOrders(): any[] {
    return this.orders.filter(ord => {
      const statusLower = String(ord.orderStatus || '').toLowerCase();
      const isCompleted = statusLower.includes('completed') || statusLower.includes('claimed');
      const isCancelledOrVoided = statusLower.includes('cancel') || statusLower.includes('void');
      return !isCompleted && !isCancelledOrVoided && ord.paymentStatus !== 'PAID' && this.matchesOrderSearch(ord);
    });
  }

  get pendingInProgressOrders(): any[] {
    return this.orders.filter(ord => {
      const statusLower = String(ord.orderStatus || '').toLowerCase();
      const isCompleted = statusLower.includes('completed') || statusLower.includes('claimed');
      const isCancelledOrVoided = statusLower.includes('cancel') || statusLower.includes('void');
      return !isCompleted && !isCancelledOrVoided && ord.paymentStatus === 'PAID' && this.matchesOrderSearch(ord);
    });
  }

  get allCompletedOrders(): any[] {
    return this.orders.filter(ord => {
      const statusLower = String(ord.orderStatus || '').toLowerCase();
      const isArchived =
        statusLower.includes('completed') ||
        statusLower.includes('claimed') ||
        statusLower.includes('cancel') ||
        statusLower.includes('void');
      return isArchived && this.matchesOrderSearch(ord);
    });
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
      if (!ord.isCancelled && !ord.isVoided) {
        current.revenue += Number(ord.total) || 0;
      }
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
      if (!ord.isCancelled && !ord.isVoided) {
        grp.dateRevenue += Number(ord.total) || 0;
      }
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
      const quantity = Number(item.quantity ?? item.qty) || 1;
      const subtotal = item.subtotal !== undefined ? Number(item.subtotal) : price * quantity;
      return {
        id: item.id,
        name: item.name || 'Menu Item',
        price,
        quantity,
        subtotal,
        note: String(item.note || '').trim()
      };
    });
  }

  private normalizeOrder(ord: any) {
    const items = this.parseOrderItems(ord.items ?? ord.items_json);
    const computedItemsTotal = items.reduce((sum: number, line: any) => sum + (Number(line.subtotal) || 0), 0);
    const total = Number(ord.total) || computedItemsTotal;
    const discountAmount = Number(ord.discount_amount ?? ord.discountAmount) || 0;
    const subtotal = Number(ord.subtotal) || total + discountAmount;

    const explicitNote = String(ord.customer_note ?? ord.customerNote ?? '').trim();
    const derivedNote = items
      .filter((i: any) => i.note)
      .map((i: any) => `${i.name}: ${i.note}`)
      .join(' | ');
    const customerNote = explicitNote || derivedNote;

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

    const orderStatus = ord.order_status || ord.orderStatus || ord.fulfillment || 'Awaiting Counter Payment';
    const paymentStatus = String(ord.payment_status || ord.paymentStatus || 'UNPAID').toUpperCase();
    const isCancelled = String(orderStatus).toLowerCase().includes('cancel');
    const isVoided = String(orderStatus).toLowerCase().includes('void') || paymentStatus === 'VOIDED';

    return {
      id: ord.pass_code || ord.passCode || ord.id,
      passCode: ord.pass_code || ord.passCode || ord.id,
      queueNumber: ord.queue_number || ord.queueNumber || '#000',
      customerId: ord.customer_id ?? ord.customerId ?? null,
      customerEmail: ord.customer_email ?? ord.customerEmail ?? null,
      customer: ord.customer_name || ord.customerName || ord.customer || 'Walk-In Customer',
      customerNote,
      dining: diningType,
      items,
      subtotal,
      discountAmount,
      total,
      paymentMethod: ord.payment_method || ord.paymentMethod || 'cash',
      paymentStatus,
      paymentReference: ord.payment_reference || ord.paymentReference || null,
      orderStatus,
      isCancelled,
      isVoided,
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
    const activeOrders = this.orders.filter(o => !o.isCancelled && !o.isVoided);
    const totalOrders = activeOrders.length;
    const totalRevenue = activeOrders
      .filter(o => o.paymentStatus === 'PAID')
      .reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    const pendingOrders = activeOrders.filter(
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
        this.syncNewCustomersFromOrders();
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
        this.syncNewCustomersFromOrders();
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
        this.syncNewCustomersFromUsers();
        this.syncLoyaltyFromD1(true);
        if (showToast) {
          this.showAlert('Accounts refreshed from D1!');
        }
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Failed to fetch users from D1:', err);
        this.customers = [];
        this.syncLoyaltyFromD1(true);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  // ==========================================
  // ADMIN CANCEL ORDER FLOW
  // ==========================================
  promptCancelOrder(order: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (!order) return;
    this.orderToCancel = order;
    this.cancelOrderReason = '';
    this.showCancelOrderModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeCancelOrderModal(): void {
    this.showCancelOrderModal = false;
    this.orderToCancel = null;
    this.cancelOrderReason = '';
    this.cancellingOrder = false;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  confirmCancelOrder(): void {
    if (!this.orderToCancel?.passCode || this.cancellingOrder) return;

    const target = this.orderToCancel;
    const reason = this.cancelOrderReason.trim();
    const orderEmail = target.customerEmail
      ? this.displayOrderEmail(target.customerEmail)
      : target.passCode;

    this.cancellingOrder = true;

    this.apiService
      .cancelOrder(target.passCode, {
        role: 'admin',
        reason
      })
      .subscribe({
        next: (res: any) => {
          const updatedStatus = res?.orderStatus || (reason ? `Cancelled (${reason})` : 'Cancelled by Admin');
          target.orderStatus = updatedStatus;
          target.isCancelled = true;

          if (this.selectedOrderReceipt && this.selectedOrderReceipt.passCode === target.passCode) {
            this.selectedOrderReceipt.orderStatus = updatedStatus;
            this.selectedOrderReceipt.isCancelled = true;
          }

          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Cancelled',
            email: orderEmail,
            details: `Cancelled order ${target.passCode}${reason ? ` (${reason})` : ''} & restored stock`
          });

          this.updateSalesStats();
          this.fetchCatalog();
          this.broadcastSync('ORDERS_UPDATED');
          this.broadcastSync('STOCK_UPDATED');
          this.closeCancelOrderModal();
          this.showAlert(`Order ${target.passCode} has been cancelled and stock restored.`);
        },
        error: (err) => {
          this.cancellingOrder = false;
          const msg = err?.error?.message || 'Failed to cancel order in database.';
          this.showAlert(msg);
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  // ==========================================
  // ADMIN VOID ORDER & ITEM-LEVEL PARTIAL VOID FLOW
  // ==========================================
  promptVoidOrder(order: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (!order) return;
    this.orderToVoid = order;
    this.voidDraftItems = Array.isArray(order.items)
      ? order.items.map((line: any) => {
          const qty = Math.max(1, Number(line.quantity ?? line.qty) || 1);
          return {
            id: line.id,
            name: line.name || 'Menu Item',
            price: Number(line.price) || 0,
            originalQty: qty,
            remainingQty: qty,
            note: String(line.note || '')
          };
        })
      : [];
    this.voidOrderReason = '';
    this.showVoidOrderModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeVoidOrderModal(): void {
    this.showVoidOrderModal = false;
    this.orderToVoid = null;
    this.voidDraftItems = [];
    this.voidOrderReason = '';
    this.voidingOrder = false;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  adjustVoidItemQty(index: number, delta: number): void {
    const line = this.voidDraftItems[index];
    if (!line) return;
    const nextQty = line.remainingQty + delta;
    if (nextQty < 0 || nextQty > line.originalQty) return;
    line.remainingQty = nextQty;
  }

  voidEntireItemLine(index: number): void {
    const line = this.voidDraftItems[index];
    if (!line) return;
    line.remainingQty = 0;
  }

  restoreVoidItemLine(index: number): void {
    const line = this.voidDraftItems[index];
    if (!line) return;
    line.remainingQty = line.originalQty;
  }

  markAllItemsForFullVoid(): void {
    this.voidDraftItems.forEach(line => {
      line.remainingQty = 0;
    });
  }

  get hasVoidChanges(): boolean {
    return this.voidDraftItems.some(line => line.remainingQty < line.originalQty);
  }

  get isFullVoidSelected(): boolean {
    if (this.voidDraftItems.length === 0) return true;
    return this.voidDraftItems.every(line => line.remainingQty === 0);
  }

  get voidedAmountPreview(): number {
    return this.voidDraftItems.reduce((sum, line) => {
      const voidedQty = Math.max(0, line.originalQty - line.remainingQty);
      return sum + voidedQty * line.price;
    }, 0);
  }

  get remainingOrderTotalPreview(): number {
    if (!this.orderToVoid) return 0;
    const remainingSubtotal = this.voidDraftItems.reduce(
      (sum, line) => sum + line.remainingQty * line.price,
      0
    );
    if (remainingSubtotal === 0) return 0;
    const discount = Number(this.orderToVoid.discountAmount) || 0;
    return Math.max(0, remainingSubtotal - discount);
  }

  confirmVoidOrder(): void {
    if (!this.orderToVoid?.passCode || this.voidingOrder) return;

    const target = this.orderToVoid;
    const reason = this.voidOrderReason.trim();
    const orderEmail = target.customerEmail
      ? this.displayOrderEmail(target.customerEmail)
      : target.passCode;

    if (this.voidDraftItems.length > 0 && !this.isFullVoidSelected) {
      if (!this.hasVoidChanges) {
        this.showAlert('Reduce or remove at least one item quantity to void, or click "Void Entire Order".');
        return;
      }

      const voidedSummary = this.voidDraftItems
        .filter(line => line.remainingQty < line.originalQty)
        .map(line => `${line.originalQty - line.remainingQty}x ${line.name}`)
        .join(', ');

      const updatedItems = this.voidDraftItems
        .filter(line => line.remainingQty > 0)
        .map(line => ({
          id: line.id,
          name: line.name,
          price: line.price,
          quantity: line.remainingQty,
          subtotal: line.price * line.remainingQty,
          note: line.note
        }));

      const newSubtotal = updatedItems.reduce((sum, line) => sum + line.subtotal, 0);
      const discount = Number(target.discountAmount) || 0;
      const newTotal = Math.max(0, newSubtotal - discount);

      this.voidingOrder = true;

      this.apiService
        .updateOrderStatus(target.passCode, {
          items: updatedItems,
          subtotal: newSubtotal,
          total: newTotal
        })
        .subscribe({
          next: (res: any) => {
            target.items = updatedItems;
            target.subtotal = newSubtotal;
            target.total = res?.total !== undefined ? Number(res.total) : newTotal;

            if (this.selectedOrderReceipt && this.selectedOrderReceipt.passCode === target.passCode) {
              this.selectedOrderReceipt.items = updatedItems;
              this.selectedOrderReceipt.subtotal = newSubtotal;
              this.selectedOrderReceipt.total = target.total;
            }

            this.recordActivityLog({
              category: this.getCurrentOperatorCategory(),
              action: 'Order Item Voided',
              email: orderEmail,
              details: `Voided [${voidedSummary}] from ${target.passCode}${reason ? ` (${reason})` : ''} • New Total: ₱${target.total}`
            });

            this.updateSalesStats();
            this.fetchCatalog();
            this.broadcastSync('ORDERS_UPDATED');
            this.broadcastSync('STOCK_UPDATED');
            this.closeVoidOrderModal();
            this.showAlert(`Voided ${voidedSummary} from ${target.passCode}. Stock restored & total updated to ₱${target.total}.`);
          },
          error: (err) => {
            this.voidingOrder = false;
            const msg = err?.error?.message || 'Failed to void selected item(s) in database.';
            this.showAlert(msg);
            this.cdr.markForCheck();
            this.cdr.detectChanges();
          }
        });
      return;
    }

    this.voidingOrder = true;

    this.apiService
      .voidOrders([target.passCode], {
        role: 'admin',
        reason
      })
      .subscribe({
        next: (res: any) => {
          const updatedStatus = res?.orderStatus || (reason ? `Voided (${reason})` : 'Voided');
          target.paymentStatus = 'VOIDED';
          target.orderStatus = updatedStatus;
          target.isVoided = true;

          if (this.selectedOrderReceipt && this.selectedOrderReceipt.passCode === target.passCode) {
            this.selectedOrderReceipt.paymentStatus = 'VOIDED';
            this.selectedOrderReceipt.orderStatus = updatedStatus;
            this.selectedOrderReceipt.isVoided = true;
          }

          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Voided',
            email: orderEmail,
            details: `Voided entire order ${target.passCode}${reason ? ` (${reason})` : ''} & restored stock`
          });

          this.updateSalesStats();
          this.fetchCatalog();
          this.broadcastSync('ORDERS_UPDATED');
          this.broadcastSync('STOCK_UPDATED');
          this.closeVoidOrderModal();
          this.showAlert(`Order ${target.passCode} has been voided and stock restored.`);
        },
        error: (err) => {
          this.voidingOrder = false;
          const msg = err?.error?.message || 'Failed to void order in database.';
          this.showAlert(msg);
          this.cdr.markForCheck();
          this.cdr.detectChanges();
        }
      });
  }

  // ==========================================
  // ADMIN EDIT ORDER (ADD / REMOVE ITEMS & QTY)
  // ==========================================
  openEditOrderModal(order: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    if (!order) return;

    this.orderToEdit = order;
    this.editOrderItems = Array.isArray(order.items)
      ? order.items.map((line: any) => ({
          id: line.id,
          name: line.name,
          price: Number(line.price) || 0,
          quantity: Math.max(1, Number(line.quantity) || 1),
          subtotal: (Number(line.price) || 0) * Math.max(1, Number(line.quantity) || 1),
          note: String(line.note || '')
        }))
      : [];
    this.editOrderCustomerNote = String(order.customerNote || '');
    this.editOrderNewItemId = this.menuItems.length > 0 ? this.menuItems[0].id : null;
    this.showEditOrderModal = true;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeEditOrderModal(): void {
    this.showEditOrderModal = false;
    this.orderToEdit = null;
    this.editOrderItems = [];
    this.editOrderCustomerNote = '';
    this.savingEditedOrder = false;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  adjustEditOrderItemQty(index: number, delta: number): void {
    const line = this.editOrderItems[index];
    if (!line) return;
    const nextQty = line.quantity + delta;
    if (nextQty <= 0) {
      this.removeEditOrderItem(index);
      return;
    }
    line.quantity = nextQty;
    line.subtotal = line.price * line.quantity;
  }

  removeEditOrderItem(index: number): void {
    this.editOrderItems.splice(index, 1);
  }

  addMenuItemToEditedOrder(): void {
    if (!this.editOrderNewItemId) return;
    const menuItem = this.menuItems.find(m => String(m.id) === String(this.editOrderNewItemId));
    if (!menuItem) return;

    const existing = this.editOrderItems.find(
      line => (line.id && String(line.id) === String(menuItem.id)) || line.name === menuItem.name
    );

    if (existing) {
      existing.quantity += 1;
      existing.subtotal = existing.price * existing.quantity;
    } else {
      const price = Number(menuItem.price) || 0;
      this.editOrderItems.push({
        id: menuItem.id,
        name: menuItem.name,
        price,
        quantity: 1,
        subtotal: price,
        note: ''
      });
    }
  }

  get editOrderComputedSubtotal(): number {
    return this.editOrderItems.reduce((sum, line) => sum + (Number(line.price) || 0) * (Number(line.quantity) || 0), 0);
  }

  get editOrderComputedTotal(): number {
    const discount = Number(this.orderToEdit?.discountAmount) || 0;
    return Math.max(0, this.editOrderComputedSubtotal - discount);
  }

  saveEditedOrder(): void {
    if (!this.orderToEdit?.passCode || this.savingEditedOrder) return;
    if (this.editOrderItems.length === 0) {
      this.showAlert('An order must have at least 1 item. Use Void or Cancel to remove the entire order.');
      return;
    }

    const target = this.orderToEdit;
    const updatedItems = this.editOrderItems.map(line => ({
      ...line,
      subtotal: (Number(line.price) || 0) * (Number(line.quantity) || 1)
    }));
    const newSubtotal = this.editOrderComputedSubtotal;
    const newTotal = this.editOrderComputedTotal;
    const newNote = this.editOrderCustomerNote.trim();

    this.savingEditedOrder = true;

    this.apiService
      .updateOrderStatus(target.passCode, {
        items: updatedItems,
        subtotal: newSubtotal,
        total: newTotal,
        customer_note: newNote
      })
      .subscribe({
        next: () => {
          target.items = updatedItems;
          target.subtotal = newSubtotal;
          target.total = newTotal;
          target.customerNote = newNote;

          if (this.selectedOrderReceipt && this.selectedOrderReceipt.passCode === target.passCode) {
            this.selectedOrderReceipt.items = updatedItems;
            this.selectedOrderReceipt.subtotal = newSubtotal;
            this.selectedOrderReceipt.total = newTotal;
            this.selectedOrderReceipt.customerNote = newNote;
          }

          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Edited',
            email: target.customerEmail ? this.displayOrderEmail(target.customerEmail) : target.passCode,
            details: `Edited items on ${target.passCode} (New Total: ₱${newTotal})`
          });

          this.updateSalesStats();
          this.broadcastSync('ORDERS_UPDATED');
          this.closeEditOrderModal();
          this.showAlert(`Order ${target.passCode} updated!`);
        },
        error: () => {
          target.items = updatedItems;
          target.subtotal = newSubtotal;
          target.total = newTotal;
          target.customerNote = newNote;
          this.updateSalesStats();
          this.closeEditOrderModal();
          this.showAlert(`Updated ${target.passCode} locally (check backend PATCH handler).`);
        }
      });
  }

  confirmCashPayment(order: any): void {
    if (!order?.passCode) return;

    const updatedStatus = 'Paid • Cooking Now';
    const orderEmail = order.customerEmail
      ? this.displayOrderEmail(order.customerEmail)
      : order.passCode;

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
          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Status Updated',
            email: orderEmail,
            details: `Confirmed payment for ${order.passCode} & set status to "${updatedStatus}"`
          });
          this.updateSalesStats();
          this.applyDailyOrderPoints(true);
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Payment confirmed & synced for ${order.passCode}.`);
        },
        error: () => {
          order.paymentStatus = 'PAID';
          order.orderStatus = updatedStatus;
          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Status Updated',
            email: orderEmail,
            details: `Confirmed payment locally for ${order.passCode} & set status to "${updatedStatus}"`
          });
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
    const orderEmail = order.customerEmail
      ? this.displayOrderEmail(order.customerEmail)
      : order.passCode;

    if (order?.passCode) {
      this.apiService.updateOrderStatus(order.passCode, { order_status: updatedStatus }).subscribe({
        next: () => {
          order.orderStatus = updatedStatus;
          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Status Updated',
            email: orderEmail,
            details: `Marked ${order.passCode} as "${updatedStatus}"`
          });
          this.updateSalesStats();
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Order ${order.passCode} marked Ready & synced to Staff.`);
        },
        error: () => {
          order.orderStatus = updatedStatus;
          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Status Updated',
            email: orderEmail,
            details: `Marked ${order.passCode} locally as "${updatedStatus}"`
          });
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
    const orderEmail = order.customerEmail
      ? this.displayOrderEmail(order.customerEmail)
      : order.passCode;

    if (order?.passCode) {
      this.apiService.updateOrderStatus(order.passCode, { order_status: updatedStatus }).subscribe({
        next: () => {
          order.orderStatus = updatedStatus;
          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Status Updated',
            email: orderEmail,
            details: `Marked ${order.passCode} as "${updatedStatus}"`
          });
          this.updateSalesStats();
          this.applyDailyOrderPoints(true);
          this.broadcastSync('ORDERS_UPDATED');
          this.showAlert(`Order ${order.passCode} completed & synced to Staff.`);
        },
        error: () => {
          order.orderStatus = updatedStatus;
          this.recordActivityLog({
            category: this.getCurrentOperatorCategory(),
            action: 'Order Status Updated',
            email: orderEmail,
            details: `Marked ${order.passCode} locally as "${updatedStatus}"`
          });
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

  private compressImageToBase64(
    file: File,
    maxWidth: number = 600,
    quality: number = 0.7
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Failed to load image for compression.'));
        img.onload = () => {
          let targetWidth = img.width;
          let targetHeight = img.height;

          if (targetWidth > maxWidth) {
            targetHeight = Math.round((img.height / img.width) * maxWidth);
            targetWidth = maxWidth;
          }

          const canvas = document.createElement('canvas');
          canvas.width = targetWidth;
          canvas.height = targetHeight;

          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Could not initialize canvas context.'));
            return;
          }

          ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
          const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve(compressedDataUrl);
        };

        img.src = String(reader.result || '');
      };

      reader.readAsDataURL(file);
    });
  }

  async onFileSelected(event: any): Promise<void> {
    const file: File | undefined = event?.target?.files?.[0];
    if (!file) return;

    this.selectedFile = file;
    this.selectedFileName = file.name;

    try {
      const compressedBase64 = await this.compressImageToBase64(file, 600, 0.7);
      this.newItem.image_url = compressedBase64;
      this.imagePreview = compressedBase64;
    } catch (err) {
      console.error('Image compression failed, falling back to raw file preview:', err);
      const reader = new FileReader();
      reader.onload = () => {
        const rawResult = String(reader.result || '');
        this.newItem.image_url = rawResult;
        this.imagePreview = rawResult;
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      };
      reader.readAsDataURL(file);
      return;
    }

    this.cdr.markForCheck();
    this.cdr.detectChanges();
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

    const itemName = this.newItem.name.trim();
    const itemPrice = Number(this.newItem.price);
    const imageValue = this.newItem.image_url || '';
    const formData = new FormData();
    formData.append('name', itemName);
    formData.append('category', this.newItem.category);
    formData.append('price', String(itemPrice));
    formData.append('stock', String(Number(this.newItem.stock ?? 50)));

    if (this.newItem.description) {
      formData.append('description', this.newItem.description);
    }
    if (imageValue) {
      formData.append('image_url', imageValue);
      formData.append('existing_image_url', imageValue);
    }
    if (this.selectedFile) {
      formData.append('image', this.selectedFile);
    }

    const operatorCategory = this.getCurrentOperatorCategory();
    const operatorEmail = this.currentUser?.email || this.currentUser?.name || '-';

    if (this.editingId) {
      this.apiService.updateMenuItem(this.editingId, formData).subscribe({
        next: () => {
          this.recordActivityLog({
            category: operatorCategory,
            action: 'Menu Item Updated',
            email: operatorEmail,
            details: `Updated "${itemName}" (₱${itemPrice})`
          });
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
          this.recordActivityLog({
            category: operatorCategory,
            action: 'Menu Item Added',
            email: operatorEmail,
            details: `Added "${itemName}" at ₱${itemPrice}`
          });
          this.showAlert('Menu item saved to database!');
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

  closeDeleteConfirm(): void {
    this.showDeleteConfirmModal = false;
    this.itemToDeleteId = null;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  closeDeleteModal(): void {
    this.closeDeleteConfirm();
  }

  confirmDelete(): void {
    if (this.itemToDeleteId === null) return;

    const idToDelete = this.itemToDeleteId;
    const deletedItem = this.menuItems.find(m => m.id === idToDelete);
    this.closeDeleteConfirm();

    this.apiService.deleteMenuItem(idToDelete).subscribe({
      next: () => {
        this.menuItems = this.menuItems.filter(item => item.id !== idToDelete);
        this.recordActivityLog({
          category: this.getCurrentOperatorCategory(),
          action: 'Menu Item Deleted',
          email: this.currentUser?.email || this.currentUser?.name || '-',
          details: `Deleted "${deletedItem?.name || `Item #${idToDelete}`}"`
        });
        this.showAlert('Item deleted from database.');
        this.broadcastSync('CATALOG_UPDATED');
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Delete failed:', err);
        this.showAlert('Could not delete item from database.');
      }
    });
  }

  getStockStatus(stock: number): string {
    if (stock <= 0) return 'Out of Stock';
    if (stock <= 10) return 'Low Stock';
    return 'In Stock';
  }

  getStockBadgeClass(stock: number): string {
    if (stock <= 0) return 'out-of-stock';
    if (stock <= 10) return 'low-stock';
    return 'in-stock';
  }

  getRestockAmount(itemId: number): number {
    return this.restockAmounts[itemId] ?? 10;
  }

  setRestockAmount(itemId: number, value: number | string): void {
    this.restockAmounts[itemId] = Math.max(0, Number(value) || 0);
  }

  private persistStockToDatabase(item: any, newStock: number): void {
    const clampedStock = Math.max(0, Number(newStock) || 0);
    const previousStock = item.stock;
    const status = this.getStockStatus(clampedStock);

    item.stock = clampedStock;
    item.status = status;

    const payload = {
      name: item.name,
      category: item.category,
      description: item.description || '',
      price: Number(item.price) || 0,
      stock: clampedStock,
      status,
      image_url: item.image_url || ''
    };

    this.apiService.updateMenuItem(item.id, payload).subscribe({
      next: () => {
        this.recordActivityLog({
          category: this.getCurrentOperatorCategory(),
          action: 'Inventory Updated',
          email: this.currentUser?.email || this.currentUser?.name || '-',
          details: `Updated "${item.name}" stock: ${previousStock} -> ${clampedStock} (${status})`
        });
        this.broadcastSync('STOCK_UPDATED');
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Failed to sync stock to database:', err);
        this.showAlert(`Updated "${item.name}" locally; check backend connection.`);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  updateStock(item: any, delta: number): void {
    const current = Number(item.stock) || 0;
    this.persistStockToDatabase(item, Math.max(0, current + delta));
  }

  adjustStock(item: any, delta: number): void {
    this.updateStock(item, delta);
  }

  applyRestock(item: any): void {
    const addQty = Number(this.restockAmounts[item.id] ?? 10) || 0;
    if (addQty <= 0) {
      this.showAlert('Enter a positive quantity to restock.');
      return;
    }
    const current = Number(item.stock) || 0;
    this.persistStockToDatabase(item, current + addQty);
    this.restockAmounts[item.id] = 10;
  }

  openRoleModal(user: any): void {
    if (!this.isMainAdmin) {
      this.showAlert('Only a main Admin can change account roles.');
      return;
    }
    this.selectedUserForRole = user;
    const currentRole = String(user.role || 'customer').toLowerCase();
    this.pendingRole =
      currentRole === 'admin' || currentRole === 'staff' || currentRole === 'customer'
        ? (currentRole as UserRoleOption)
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

  selectPendingRole(role: UserRoleOption): void {
    this.pendingRole = role;
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  saveUserRole(): void {
    if (!this.isMainAdmin) {
      this.closeRoleModal();
      this.showAlert('Only a main Admin can change account roles.');
      return;
    }
    if (!this.selectedUserForRole) return;

    const targetUser = this.selectedUserForRole;
    const previousRole = String(targetUser.role || 'customer').toUpperCase();
    const newRole = this.pendingRole;
    const rawIdentifier = this.formatEmailField(targetUser.email || targetUser.name);
    const logEmail =
      newRole === 'customer' && rawIdentifier.includes('@')
        ? this.maskCustomerEmail(rawIdentifier)
        : rawIdentifier;

    this.apiService.updateUserRole(targetUser.id, newRole).subscribe({
      next: () => {
        targetUser.role = newRole;
        this.recordActivityLog({
          category: this.getCurrentOperatorCategory(),
          action: 'Role Changed',
          email: logEmail,
          details: `Changed ${targetUser.name || logEmail} role from ${previousRole} to ${newRole.toUpperCase()}`
        });
        this.closeRoleModal();
        this.syncLoyaltyFromD1(true);
        this.showAlert(`Updated ${targetUser.name || logEmail}'s role to ${newRole.toUpperCase()}!`);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      },
      error: () => {
        targetUser.role = newRole;
        this.recordActivityLog({
          category: this.getCurrentOperatorCategory(),
          action: 'Role Changed',
          email: logEmail,
          details: `Changed ${targetUser.name || logEmail} role locally from ${previousRole} to ${newRole.toUpperCase()}`
        });
        this.closeRoleModal();
        this.syncLoyaltyFromD1(true);
        this.showAlert(`Updated ${targetUser.name || logEmail}'s role to ${newRole.toUpperCase()} (local).`);
        this.cdr.markForCheck();
        this.cdr.detectChanges();
      }
    });
  }

  private refreshCustomerOrdersList(customer: any): void {
    const targetId = customer?.id !== undefined && customer?.id !== null ? String(customer.id).trim() : '';
    const targetEmail = customer?.email ? String(customer.email).toLowerCase().trim() : '';
    const targetName = customer?.name ? String(customer.name).toLowerCase().trim() : '';

    this.customerOrders = this.orders.filter(ord => {
      const ordId = ord.customerId !== undefined && ord.customerId !== null ? String(ord.customerId).trim() : '';
      const ordEmail = ord.customerEmail ? String(ord.customerEmail).toLowerCase().trim() : '';
      const ordCustomer = String(ord.customer || '').toLowerCase().trim();

      if (targetId && ordId && targetId === ordId) return true;
      if (targetEmail && ordEmail && targetEmail === ordEmail) return true;
      if (targetName && ordCustomer && targetName === ordCustomer) return true;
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

  openOrderReceipt(order: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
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

  printReceipt(): void {
    this.printOrderReceipt();
  }
}