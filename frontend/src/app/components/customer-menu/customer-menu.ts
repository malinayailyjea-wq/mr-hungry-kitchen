import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink, Router, ActivatedRoute } from '@angular/router';
import { ApiService } from '../../services/api.service';
import { generateRealQrDataUrl } from '../../utils/qr-code.util';

export type PaymentMethodType = 'cash' | 'gcash' | 'maya' | 'card';
export type DiningOptionType = 'dine-in' | 'take-out';
export type OrderWorkflowStatus = 'Awaiting Counter Payment' | 'Paid • Cooking Now';
export type LoyaltyRewardOption = 'FREE_DRINK' | 'FREE_FRIES' | 'DISCOUNT_15';

export interface LoyaltyState {
  stamps: number;
  goal: number;
  lastStampDateKey: string | null;
  rewardUnlocked: boolean;
  selectedReward: LoyaltyRewardOption;
  stampedDates: string[];
}

export interface GeneratedQrPass {
  passCode: string;
  queueNumber: string;
  customerName: string;
  customerId: any;
  customerEmail: string | null;
  createdAt: string;
  diningOption: DiningOptionType;
  items: any[];
  customerNote?: string;
  subtotal: number;
  discountAmount: number;
  loyaltyRewardApplied: LoyaltyRewardOption | null;
  total: number;
  paymentMethod: PaymentMethodType;
  paymentStatus: 'UNPAID' | 'PAID';
  orderStatus: OrderWorkflowStatus;
  estimatedPickupMinutes: number;
  qrDataUrl: string;
}

@Component({
  selector: 'app-customer-menu',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './customer-menu.html',
  styleUrl: './customer-menu.css'
})
export class CustomerMenu implements OnInit, OnDestroy {
  categories: string[] = [
    'all',
    'rice meals',
    'pasta',
    'fries & sides',
    'burgers & sandwiches',
    'drinks',
    'desserts'
  ];

  selectedCategory: string = 'all';
  searchQuery: string = '';

  menuItems: any[] = [];
  cart: any[] = [];
  loading: boolean = true;

  stockNoticeMessage: string = '';

  isLoggedIn: boolean = false;
  currentUser: any = null;
  isAdminUser: boolean = false;
  isStaffUser: boolean = false;
  showLoginModal: boolean = false;

  loyalty: LoyaltyState = {
    stamps: 0,
    goal: 10,
    lastStampDateKey: null,
    rewardUnlocked: false,
    selectedReward: 'FREE_DRINK',
    stampedDates: []
  };
  applyRewardToOrder: boolean = false;
  loyaltyNotice: string = '';

  showAddModal: boolean = false;
  selectedProduct: any = null;
  modalQuantity: number = 1;
  modalNote: string = '';

  showMobileCartModal: boolean = false;

  showPaymentModal: boolean = false;
  selectedDiningOption: DiningOptionType | null = null;
  selectedPaymentMethod: PaymentMethodType | null = null;
  processingPayment: boolean = false;
  paymentError: string = '';

  showSelectionAlertModal: boolean = false;
  selectionAlertMessage: string = '';

  showQrPassModal: boolean = false;
  generatedPass: GeneratedQrPass | null = null;
  copiedPassCode: boolean = false;

  showLogoutConfirmModal: boolean = false;

  loadingMessages: string[] = [
    'Connecting to D1 database...',
    'Fetching fresh menu items...',
    'Loading delicious options for you...',
    'Almost ready to serve your delicious meal...'
  ];
  currentLoadingMessage: string = this.loadingMessages[0];
  private messageInterval: any;

  slides: string[] = [
    'assets/bg1.jpg',
    'assets/bg2.jpg',
    'assets/bg3.jpg',
    'assets/bg4.jpg'
  ];
  currentSlideIndex = 0;
  private slideInterval: any;

  constructor(
    private apiService: ApiService,
    private cdr: ChangeDetectorRef,
    private router: Router,
    private route: ActivatedRoute
  ) {}

  ngOnInit(): void {
    const sessionData = localStorage.getItem('currentUser');
    if (sessionData) {
      try {
        this.currentUser = JSON.parse(sessionData);
        this.isLoggedIn = Boolean(this.currentUser);
        const normalizedRole = String(this.currentUser?.role || '').toLowerCase().trim();
        this.isAdminUser = normalizedRole === 'admin';
        this.isStaffUser = normalizedRole === 'staff';
      } catch {
        this.currentUser = null;
        this.isLoggedIn = false;
        this.isAdminUser = false;
        this.isStaffUser = false;
      }
    }

    this.loadLoyaltyState();
    this.startLoadingMessages();
    this.startSlideShow();
    this.fetchMenuItems();
    this.handleXenditReturnQueryParams();
  }

  ngOnDestroy(): void {
    this.stopLoadingMessages();
    if (this.slideInterval) {
      clearInterval(this.slideInterval);
    }
  }

  getAvailableStock(item: any): number | null {
    if (!item) return null;
    const rawStock =
      item.stock ??
      item.stock_quantity ??
      item.quantity_available ??
      item.available_stock ??
      item.qty;

    if (rawStock !== undefined && rawStock !== null && rawStock !== '') {
      const parsed = Number(rawStock);
      if (!Number.isNaN(parsed)) {
        return Math.max(0, parsed);
      }
    }
    return null;
  }

  isOutOfStock(item: any): boolean {
    if (!item) return true;

    const numericStock = this.getAvailableStock(item);
    if (numericStock !== null && numericStock <= 0) {
      return true;
    }

    if (item.in_stock === false || item.inStock === false || item.is_available === false || item.available === false) {
      return true;
    }

    const statusText = String(item.stock_status ?? item.status ?? '').toLowerCase().trim();
    if (
      statusText === 'no stock' ||
      statusText === 'out of stock' ||
      statusText === 'out_of_stock' ||
      statusText === 'unavailable' ||
      statusText === 'sold out'
    ) {
      return true;
    }

    return false;
  }

  getStockLabel(item: any): string {
    if (this.isOutOfStock(item)) {
      return 'No stock';
    }
    const numericStock = this.getAvailableStock(item);
    return numericStock !== null ? `${numericStock} in stock` : 'Available';
  }

  private setStockNotice(message: string): void {
    this.stockNoticeMessage = message;
    this.cdr.detectChanges();
  }

  clearStockNotice(): void {
    this.stockNoticeMessage = '';
  }

  private findLatestMenuItem(item: any): any {
    if (!item) return null;
    return this.menuItems.find((m: any) => m.id === item.id) || item;
  }

  goToStaffDashboard(): void {
    if (!this.isLoggedIn || !this.isStaffUser) {
      return;
    }
    this.router.navigate(['/kiosk']);
  }

  private handleXenditReturnQueryParams(): void {
    const queryParams = this.route.snapshot.queryParamMap;
    const xenditStatus = queryParams.get('xendit_status');
    const passCode = queryParams.get('passCode');

    if (!passCode || !xenditStatus) return;

    const pendingKey = `mrHungryPendingXendit_${passCode}`;
    const rawPending = localStorage.getItem(pendingKey);
    let pendingData: any = null;

    if (rawPending) {
      try {
        pendingData = JSON.parse(rawPending);
      } catch {
        pendingData = null;
      }
    }

    if (xenditStatus === 'paid' && pendingData?.invoiceId) {
      this.processingPayment = true;
      this.apiService.checkXenditInvoice(pendingData.invoiceId).subscribe({
        next: (res: any) => {
          this.processingPayment = false;
          if (res?.paid) {
            localStorage.removeItem(pendingKey);
            const updatedPass: GeneratedQrPass = {
              ...(pendingData.passRecord || {}),
              diningOption: pendingData.passRecord?.diningOption || 'dine-in',
              paymentStatus: 'PAID',
              orderStatus: 'Paid • Cooking Now',
              estimatedPickupMinutes: 12,
              qrDataUrl:
                pendingData.passRecord?.qrDataUrl ||
                generateRealQrDataUrl(
                  JSON.stringify({
                    passCode,
                    queueNumber: pendingData.passRecord?.queueNumber || '#001'
                  }),
                  240
                )
            };

            this.savePassToLocalStorage(updatedPass);
            this.generatedPass = updatedPass;
            this.showQrPassModal = true;
          } else {
            this.paymentError = 'Xendit payment is not marked PAID yet.';
            this.showPaymentModal = true;
          }
          this.router.navigate([], {
            queryParams: { xendit_status: null, passCode: null },
            queryParamsHandling: 'merge',
            replaceUrl: true
          });
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          console.error('Error verifying Xendit invoice:', err);
          this.processingPayment = false;
          this.paymentError = 'Could not verify payment status with Xendit.';
          this.showPaymentModal = true;
          this.cdr.detectChanges();
        }
      });
    } else if (xenditStatus === 'failed') {
      localStorage.removeItem(pendingKey);
      this.paymentError = 'Online payment was not completed or failed. You can try again or choose Cash.';
      this.showPaymentModal = true;
      this.router.navigate([], {
        queryParams: { xendit_status: null, passCode: null },
        queryParamsHandling: 'merge',
        replaceUrl: true
      });
      this.cdr.detectChanges();
    }
  }

  private savePassToLocalStorage(passRecord: GeneratedQrPass): void {
    const existingPasses = JSON.parse(localStorage.getItem('mrHungryQrPasses') || '[]');
    const filtered = Array.isArray(existingPasses)
      ? existingPasses.filter((p: any) => p?.passCode !== passRecord.passCode)
      : [];
    filtered.unshift(passRecord);
    localStorage.setItem('mrHungryQrPasses', JSON.stringify(filtered.slice(0, 30)));
  }

  private getTodayDateKey(): string {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  private getLoyaltyStorageKey(): string {
    const userKey = this.currentUser?.id ?? this.currentUser?.email ?? this.currentUser?.name ?? 'guest';
    return `mrHungryLoyalty_${String(userKey).toLowerCase()}`;
  }

  loadLoyaltyState(): void {
    const defaultState: LoyaltyState = {
      stamps: 0,
      goal: 10,
      lastStampDateKey: null,
      rewardUnlocked: false,
      selectedReward: 'FREE_DRINK',
      stampedDates: []
    };

    if (!this.isLoggedIn) {
      this.loyalty = defaultState;
      this.applyRewardToOrder = false;
      this.loyaltyNotice = 'Sign in to collect 1 loyalty stamp per day across 10 separate dates.';
      return;
    }

    try {
      const saved = JSON.parse(localStorage.getItem(this.getLoyaltyStorageKey()) || 'null');
      if (saved && typeof saved === 'object') {
        this.loyalty = {
          ...defaultState,
          ...saved,
          goal: 10,
          stampedDates: Array.isArray(saved.stampedDates) ? saved.stampedDates : []
        };
      } else {
        this.loyalty = defaultState;
      }
    } catch {
      this.loyalty = defaultState;
    }

    // Sync points from D1 so customer balance matches across devices
    this.apiService.getLoyaltyPoints().subscribe({
      next: (rows: any) => {
        const list = Array.isArray(rows) ? rows : [];
        const myId = this.currentUser?.id !== undefined && this.currentUser?.id !== null ? Number(this.currentUser.id) : null;
        const myEmail = String(this.currentUser?.email || '').toLowerCase().trim();

        const matched = list.find(
          (r: any) =>
            (myId !== null && Number(r.customerId) === myId) ||
            (myEmail && String(r.customerEmail || '').toLowerCase().trim() === myEmail)
        );

        if (matched) {
          const pts = Math.max(0, Number(matched.points) || 0);
          const derivedStamps = Math.min(10, Math.floor(pts / 10));
          if (derivedStamps > this.loyalty.stamps) {
            this.loyalty.stamps = derivedStamps;
            if (this.loyalty.stamps >= this.loyalty.goal) {
              this.loyalty.rewardUnlocked = true;
            }
          }
          this.saveLoyaltyState(false);
        }

        this.applyRewardToOrder = this.loyalty.rewardUnlocked;
        this.refreshLoyaltyNotice();
        this.cdr.detectChanges();
      },
      error: () => {
        this.applyRewardToOrder = this.loyalty.rewardUnlocked;
        this.refreshLoyaltyNotice();
      }
    });

    this.applyRewardToOrder = this.loyalty.rewardUnlocked;
    this.refreshLoyaltyNotice();
  }

  private saveLoyaltyState(syncToD1: boolean = true): void {
    if (!this.isLoggedIn) return;
    const pointsTotal = this.loyalty.stamps * 10;

    localStorage.setItem(
      this.getLoyaltyStorageKey(),
      JSON.stringify({
        ...this.loyalty,
        customerId: this.currentUser?.id ?? null,
        customerEmail: this.currentUser?.email ?? '',
        points: pointsTotal
      })
    );

    if (syncToD1 && this.currentUser?.id && this.currentUser?.email) {
      const numericId = Number(this.currentUser.id);
      if (!Number.isNaN(numericId)) {
        this.apiService
          .saveLoyaltyPoints({
            customerId: numericId,
            customerEmail: String(this.currentUser.email).toLowerCase().trim(),
            points: pointsTotal
          })
          .subscribe({ error: () => {} });
      }
    }
  }

  private refreshLoyaltyNotice(): void {
    if (!this.isLoggedIn) {
      this.loyaltyNotice = 'Sign in to earn 1 stamp per order on separate dates.';
      return;
    }
    if (this.loyalty.rewardUnlocked) {
      this.loyaltyNotice = 'Reward unlocked! Choose a Free Drink, Free Fries, or 15% discount below.';
      return;
    }
    const today = this.getTodayDateKey();
    if (this.loyalty.lastStampDateKey === today) {
      this.loyaltyNotice = 'Stamp counted for today. Order on another date for your next stamp!';
    } else {
      const remaining = Math.max(0, this.loyalty.goal - this.loyalty.stamps);
      this.loyaltyNotice = `${remaining} more order date${remaining === 1 ? '' : 's'} to unlock your reward.`;
    }
  }

  get stampSlots(): boolean[] {
    return Array.from({ length: this.loyalty.goal }, (_, idx) => idx < this.loyalty.stamps);
  }

  getRewardLabel(reward: LoyaltyRewardOption): string {
    if (reward === 'FREE_DRINK') return 'Free Drink (1 item from Drinks)';
    if (reward === 'FREE_FRIES') return 'Free Fries (1 item from Fries & Sides)';
    return '15% Loyalty Discount';
  }

  getCartSubtotal(): number {
    return this.cart.reduce(
      (sum: number, item: any) => sum + Number(item.price) * Number(item.quantity),
      0
    );
  }

  getLoyaltyDiscountAmount(): number {
    const subtotal = this.getCartSubtotal();
    if (!this.isLoggedIn || !this.loyalty.rewardUnlocked || !this.applyRewardToOrder || subtotal <= 0) {
      return 0;
    }

    if (this.loyalty.selectedReward === 'DISCOUNT_15') {
      return Math.round(subtotal * 0.15);
    }

    if (this.loyalty.selectedReward === 'FREE_DRINK') {
      const drink = this.cart.find(
        (item: any) => String(item.category || '').toLowerCase().trim() === 'drinks'
      );
      return drink ? Number(drink.price) || 0 : 0;
    }

    if (this.loyalty.selectedReward === 'FREE_FRIES') {
      const fries = this.cart.find(
        (item: any) => String(item.category || '').toLowerCase().trim() === 'fries & sides'
      );
      return fries ? Number(fries.price) || 0 : 0;
    }

    return 0;
  }

  private recordDailyLoyaltyStampIfEligible(): LoyaltyRewardOption | null {
    if (!this.isLoggedIn) return null;

    let appliedReward: LoyaltyRewardOption | null = null;
    if (this.loyalty.rewardUnlocked && this.applyRewardToOrder && this.getLoyaltyDiscountAmount() > 0) {
      appliedReward = this.loyalty.selectedReward;
      this.loyalty.rewardUnlocked = false;
      this.applyRewardToOrder = false;
      this.loyalty.stamps = 0;
      this.loyalty.stampedDates = [];
    }

    const today = this.getTodayDateKey();
    if (this.loyalty.lastStampDateKey !== today && this.loyalty.stamps < this.loyalty.goal) {
      this.loyalty.stamps += 1;
      this.loyalty.lastStampDateKey = today;
      if (!this.loyalty.stampedDates.includes(today)) {
        this.loyalty.stampedDates.push(today);
      }
      if (this.loyalty.stamps >= this.loyalty.goal) {
        this.loyalty.rewardUnlocked = true;
        this.applyRewardToOrder = true;
      }
    }

    this.saveLoyaltyState(true);
    this.refreshLoyaltyNotice();
    return appliedReward;
  }

  startLoadingMessages(): void {
    let index = 0;
    this.currentLoadingMessage = this.loadingMessages[0];
    this.stopLoadingMessages();

    this.messageInterval = setInterval(() => {
      index = (index + 1) % this.loadingMessages.length;
      this.currentLoadingMessage = this.loadingMessages[index];
      this.cdr.detectChanges();
    }, 1200);
  }

  stopLoadingMessages(): void {
    if (this.messageInterval) {
      clearInterval(this.messageInterval);
      this.messageInterval = null;
    }
  }

  startSlideShow(): void {
    this.slideInterval = setInterval(() => {
      this.currentSlideIndex = (this.currentSlideIndex + 1) % this.slides.length;
      this.cdr.detectChanges();
    }, 4000);
  }

  fetchMenuItems(): void {
    this.loading = true;
    this.startLoadingMessages();

    this.apiService.getMenuItems().subscribe({
      next: (data: any) => {
        this.menuItems = Array.isArray(data) ? data : [];
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Failed to connect to D1 backend database:', err);
        this.menuItems = [];
        this.cdr.detectChanges();
      }
    });

    setTimeout(() => {
      this.loading = false;
      this.stopLoadingMessages();
      this.cdr.detectChanges();
    }, 1500);
  }

  selectCategory(category: string): void {
    this.selectedCategory = category;
    this.clearStockNotice();
  }

  clearSearch(): void {
    this.searchQuery = '';
  }

  get filteredItems() {
    const query = this.searchQuery.trim().toLowerCase();
    const isAll = this.selectedCategory.toLowerCase().trim() === 'all';

    return this.menuItems.filter((item: any) => {
      const matchesCategory =
        isAll ||
        (item.category &&
          item.category.toLowerCase().trim() === this.selectedCategory.toLowerCase().trim());

      if (!matchesCategory) return false;
      if (!query) return true;

      const nameMatch = String(item.name || '').toLowerCase().includes(query);
      const descMatch = String(item.description || '').toLowerCase().includes(query);
      const catMatch = String(item.category || '').toLowerCase().includes(query);
      return nameMatch || descMatch || catMatch;
    });
  }

  getTotalItemCount(): number {
    return this.cart.reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0);
  }

  getModalSubtotal(): number {
    const price = Number(this.selectedProduct?.price) || 0;
    const qty = Number(this.modalQuantity) || 1;
    return price * qty;
  }

  onAddToCart(product: any): void {
    if (!this.isLoggedIn) {
      this.showLoginModal = true;
      return;
    }

    const latestProduct = this.findLatestMenuItem(product);
    if (this.isOutOfStock(latestProduct)) {
      this.setStockNotice(`${latestProduct?.name || 'This item'} is currently out of stock (no stock).`);
      return;
    }

    this.clearStockNotice();
    this.selectedProduct = latestProduct;
    const existingItem = this.cart.find((cartItem: any) => cartItem.id === latestProduct.id);
    const maxStock = this.getAvailableStock(latestProduct);
    const desiredQty = existingItem ? Number(existingItem.quantity) : 1;
    this.modalQuantity = maxStock !== null ? Math.min(desiredQty, Math.max(1, maxStock)) : desiredQty;
    this.modalNote = existingItem?.note || '';
    this.showAddModal = true;
  }

  closeAddModal(): void {
    this.showAddModal = false;
    this.selectedProduct = null;
    this.modalQuantity = 1;
    this.modalNote = '';
  }

  incrementModalQty(): void {
    const current = Number(this.modalQuantity) || 0;
    const maxStock = this.getAvailableStock(this.selectedProduct);
    if (maxStock !== null && current >= maxStock) {
      this.setStockNotice(`Only ${maxStock} left in stock for ${this.selectedProduct?.name || 'this item'}.`);
      return;
    }
    this.clearStockNotice();
    this.modalQuantity = current + 1;
  }

  decrementModalQty(): void {
    const current = Number(this.modalQuantity) || 1;
    if (current > 1) {
      this.clearStockNotice();
      this.modalQuantity = current - 1;
    }
  }

  onModalQtyInput(value: any): void {
    const parsed = parseInt(value, 10);
    if (isNaN(parsed) || parsed < 1) {
      this.modalQuantity = 1;
      return;
    }
    const maxStock = this.getAvailableStock(this.selectedProduct);
    if (maxStock !== null && parsed > maxStock) {
      this.modalQuantity = Math.max(1, maxStock);
      this.setStockNotice(`Only ${maxStock} left in stock for ${this.selectedProduct?.name || 'this item'}.`);
    } else {
      this.clearStockNotice();
      this.modalQuantity = parsed;
    }
  }

  confirmAddToCart(): void {
    if (!this.selectedProduct) return;

    const latestProduct = this.findLatestMenuItem(this.selectedProduct);
    if (this.isOutOfStock(latestProduct)) {
      this.setStockNotice(`${latestProduct?.name || 'This item'} is out of stock (no stock).`);
      this.closeAddModal();
      return;
    }

    const maxStock = this.getAvailableStock(latestProduct);
    let qty = Math.max(1, parseInt(String(this.modalQuantity), 10) || 1);
    if (maxStock !== null && qty > maxStock) {
      qty = maxStock;
      this.setStockNotice(`Quantity adjusted to ${maxStock}, the maximum available stock.`);
    }

    const trimmedNote = String(this.modalNote || '').trim();
    const existingItem = this.cart.find((cartItem: any) => cartItem.id === latestProduct.id);

    if (existingItem) {
      existingItem.quantity = qty;
      existingItem.note = trimmedNote;
    } else {
      this.cart.push({ ...latestProduct, quantity: qty, note: trimmedNote });
    }

    this.closeAddModal();
  }

  openLoginAlertModal(): void {
    this.showLoginModal = true;
  }

  closeLoginModal(): void {
    this.showLoginModal = false;
  }

  openMobileCartModal(): void {
    if (!this.isLoggedIn) {
      this.showLoginModal = true;
      return;
    }
    this.showMobileCartModal = true;
  }

  closeMobileCartModal(): void {
    this.showMobileCartModal = false;
  }

  addToCart(item: any): void {
    const latestItem = this.findLatestMenuItem(item);
    if (this.isOutOfStock(latestItem)) {
      this.setStockNotice(`${latestItem?.name || 'This item'} is out of stock (no stock).`);
      return;
    }

    const maxStock = this.getAvailableStock(latestItem);
    const existingItem = this.cart.find((cartItem: any) => cartItem.id === latestItem.id);

    if (existingItem) {
      if (maxStock !== null && Number(existingItem.quantity) >= maxStock) {
        this.setStockNotice(`No more stock available for ${latestItem?.name || 'This item'} (${maxStock} max).`);
        return;
      }
      this.clearStockNotice();
      existingItem.quantity = Number(existingItem.quantity || 0) + 1;
    } else {
      this.clearStockNotice();
      this.cart.push({ ...latestItem, quantity: 1, note: '' });
    }
  }

  increaseQuantity(item: any): void {
    const latestItem = this.findLatestMenuItem(item);
    if (this.isOutOfStock(latestItem)) {
      this.setStockNotice(`${latestItem?.name || 'This item'} is out of stock (no stock).`);
      this.removeFromCart(item);
      return;
    }

    const maxStock = this.getAvailableStock(latestItem);
    const currentQty = Number(item.quantity) || 0;
    if (maxStock !== null && currentQty >= maxStock) {
      this.setStockNotice(`Only ${maxStock} in stock for ${latestItem?.name || 'this item'}.`);
      return;
    }

    this.clearStockNotice();
    item.quantity = currentQty + 1;
  }

  decreaseQuantity(item: any): void {
    if (item.quantity > 1) {
      this.clearStockNotice();
      item.quantity--;
    } else {
      this.removeFromCart(item);
    }
  }

  updateCartQuantity(item: any, value: any): void {
    const parsed = parseInt(value, 10);
    if (isNaN(parsed) || parsed <= 0) {
      this.removeFromCart(item);
      return;
    }

    const latestItem = this.findLatestMenuItem(item);
    if (this.isOutOfStock(latestItem)) {
      this.setStockNotice(`${latestItem?.name || 'This item'} is out of stock (no stock).`);
      this.removeFromCart(item);
      return;
    }

    const maxStock = this.getAvailableStock(latestItem);
    if (maxStock !== null && parsed > maxStock) {
      item.quantity = maxStock;
      this.setStockNotice(`Only ${maxStock} in stock for ${latestItem?.name || 'this item'}.`);
    } else {
      this.clearStockNotice();
      item.quantity = parsed;
    }
  }

  removeFromCart(item: any): void {
    this.cart = this.cart.filter((cartItem: any) => cartItem.id !== item.id);
    if (this.cart.length === 0) {
      this.showMobileCartModal = false;
    }
  }

  clearCart(): void {
    this.cart = [];
    this.clearStockNotice();
    this.showMobileCartModal = false;
  }

  getCartTotal(): number {
    const subtotal = this.getCartSubtotal();
    const discount = this.getLoyaltyDiscountAmount();
    return Math.max(0, subtotal - discount);
  }

  selectDiningOption(option: DiningOptionType): void {
    this.selectedDiningOption = option;
    this.paymentError = '';
  }

  selectPaymentMethod(method: PaymentMethodType): void {
    this.selectedPaymentMethod = method;
    this.paymentError = '';
  }

  getDiningOptionLabel(option: DiningOptionType | null = this.selectedDiningOption): string {
    return option === 'take-out' ? 'Take-Out' : 'Dine-In';
  }

  openSelectionAlert(message: string): void {
    this.selectionAlertMessage = message;
    this.showSelectionAlertModal = true;
  }

  closeSelectionAlertModal(): void {
    this.showSelectionAlertModal = false;
    this.selectionAlertMessage = '';
  }

  private validateCartStockBeforeCheckout(): boolean {
    for (const cartItem of this.cart) {
      const latestItem = this.findLatestMenuItem(cartItem);
      if (this.isOutOfStock(latestItem)) {
        this.openSelectionAlert(
          `"${cartItem.name}" has no stock left. Please remove it from your order before proceeding.`
        );
        return false;
      }
      const maxStock = this.getAvailableStock(latestItem);
      if (maxStock !== null && Number(cartItem.quantity) > maxStock) {
        this.openSelectionAlert(
          `Only ${maxStock} of "${cartItem.name}" is in stock. Please lower the quantity in your cart.`
        );
        return false;
      }
    }
    return true;
  }

  proceedToQrPass(): void {
    if (!this.isLoggedIn) {
      this.showLoginModal = true;
      return;
    }
    if (this.cart.length === 0) return;
    if (!this.validateCartStockBeforeCheckout()) return;

    this.showMobileCartModal = false;
    this.paymentError = '';
    this.selectedDiningOption = null;
    this.selectedPaymentMethod = null;
    this.showPaymentModal = true;
  }

  closePaymentModal(): void {
    if (this.processingPayment) return;
    this.showPaymentModal = false;
    this.paymentError = '';
  }

  isOnlineMethod(method: PaymentMethodType | null): boolean {
    return method === 'gcash' || method === 'maya' || method === 'card';
  }

  confirmPaymentAndGeneratePass(): void {
    if (this.cart.length === 0 || this.processingPayment) return;
    if (!this.validateCartStockBeforeCheckout()) {
      this.showPaymentModal = false;
      return;
    }

    if (!this.selectedDiningOption && !this.selectedPaymentMethod) {
      this.openSelectionAlert('Please select a Dining Option (Dine-In or Take-Out) and a Payment Option before continuing.');
      return;
    }

    if (!this.selectedDiningOption) {
      this.openSelectionAlert('Please choose whether your order is for Dine-In or Take-Out.');
      return;
    }

    if (!this.selectedPaymentMethod) {
      this.openSelectionAlert('Please choose a Payment Option (GCash, Maya, Debit / Credit, or Cash).');
      return;
    }

    const diningOption: DiningOptionType = this.selectedDiningOption;
    const paymentMethod: PaymentMethodType = this.selectedPaymentMethod;
    const isOnline = this.isOnlineMethod(paymentMethod);

    this.paymentError = '';
    this.processingPayment = true;

    const { passCode, queueNumber } = this.generateOrderNumbers();
    const itemsSnapshot = this.cart.map((item: any) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      price: Number(item.price),
      quantity: Number(item.quantity),
      subtotal: Number(item.price) * Number(item.quantity),
      note: String(item.note || '').trim()
    }));

    const combinedCustomerNote = itemsSnapshot
      .filter((i: any) => i.note)
      .map((i: any) => `${i.name}: ${i.note}`)
      .join(' | ');

    const subtotal = this.getCartSubtotal();
    const discountAmount = this.getLoyaltyDiscountAmount();
    const total = Math.max(0, subtotal - discountAmount);
    const loyaltyRewardApplied = this.recordDailyLoyaltyStampIfEligible();

    const customerName = this.currentUser?.name || 'Guest';
    const customerId = this.currentUser?.id ?? null;
    const customerEmail = this.currentUser?.email
      ? String(this.currentUser.email).toLowerCase().trim()
      : null;
    const createdAt = new Date().toLocaleString();

    const paymentStatus: 'UNPAID' | 'PAID' = 'UNPAID';
    const orderStatus: OrderWorkflowStatus = 'Awaiting Counter Payment';
    const estimatedPickupMinutes = 0;

    const qrPayload = JSON.stringify({
      passCode,
      queueNumber
    });

    const qrDataUrl = generateRealQrDataUrl(qrPayload, 240);

    const passRecord: GeneratedQrPass = {
      passCode,
      queueNumber,
      customerName,
      customerId,
      customerEmail,
      createdAt,
      diningOption,
      items: itemsSnapshot,
      customerNote: combinedCustomerNote,
      subtotal,
      discountAmount,
      loyaltyRewardApplied,
      total,
      paymentMethod,
      paymentStatus,
      orderStatus,
      estimatedPickupMinutes,
      qrDataUrl
    };

    const finalizeCashPassModal = () => {
      this.savePassToLocalStorage(passRecord);
      this.generatedPass = passRecord;
      this.cart = [];
      this.processingPayment = false;
      this.showPaymentModal = false;
      this.showQrPassModal = true;
      this.copiedPassCode = false;
      this.cdr.detectChanges();
    };

    this.apiService
      .createOrder({
        ...passRecord,
        customer_note: combinedCustomerNote,
        loyaltyStamps: this.loyalty.stamps,
        loyaltyLastStampDate: this.loyalty.lastStampDateKey
      })
      .subscribe({
        next: () => {
          if (!isOnline) {
            finalizeCashPassModal();
            return;
          }

          this.apiService
            .createXenditInvoice({
              passCode,
              amount: total,
              customerEmail: customerEmail || undefined,
              customerName,
              paymentMethod,
              description: `Mr. Hungry Kitchen Order ${passCode} (${this.getDiningOptionLabel(diningOption)})`
            })
            .subscribe({
              next: (invoiceRes: any) => {
                if (invoiceRes?.success && invoiceRes?.invoiceUrl) {
                  localStorage.setItem(
                    `mrHungryPendingXendit_${passCode}`,
                    JSON.stringify({
                      invoiceId: invoiceRes.invoiceId,
                      passRecord
                    })
                  );
                  this.cart = [];
                  window.location.href = invoiceRes.invoiceUrl;
                } else {
                  this.processingPayment = false;
                  this.paymentError =
                    invoiceRes?.message || 'Could not create Xendit checkout link.';
                  this.cdr.detectChanges();
                }
              },
              error: (invErr: any) => {
                console.error('Xendit create invoice error:', invErr);
                this.processingPayment = false;
                this.paymentError =
                  invErr?.error?.message ||
                  'Failed to connect to Xendit payment service.';
                this.cdr.detectChanges();
              }
            });
        },
        error: (err: any) => {
          console.error('Failed to save order to D1:', err);
          this.processingPayment = false;
          this.paymentError = 'Failed to save order before starting payment.';
          this.cdr.detectChanges();
        }
      });
  }

  closeQrPassModal(): void {
    this.showQrPassModal = false;
    this.copiedPassCode = false;
  }

  private generateOrderNumbers(): { passCode: string; queueNumber: string } {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');

    const random4 = this.randomDigits(4);
    const queueNum = String(Math.floor(1 + Math.random() * 999)).padStart(3, '0');

    return {
      passCode: `MHK-${yyyy}${mm}${dd}-${random4}`,
      queueNumber: `#${queueNum}`
    };
  }

  private randomDigits(length: number): string {
    let result = '';
    if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
      const array = new Uint32Array(length);
      window.crypto.getRandomValues(array);
      for (let i = 0; i < length; i++) {
        result += (array[i] % 10).toString();
      }
      return result;
    }
    for (let i = 0; i < length; i++) {
      result += Math.floor(Math.random() * 10).toString();
    }
    return result;
  }

  copyPassNumber(): void {
    if (!this.generatedPass) return;
    const textToCopy = `${this.generatedPass.passCode} (Queue ${this.generatedPass.queueNumber})`;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textToCopy).then(() => {
        this.copiedPassCode = true;
        this.cdr.detectChanges();
        setTimeout(() => {
          this.copiedPassCode = false;
          this.cdr.detectChanges();
        }, 2000);
      });
    }
  }

  saveQrPassToDevice(): void {
    if (!this.generatedPass) return;

    const pass = this.generatedPass;
    const diningLabel = (pass.diningOption || 'dine-in') === 'dine-in' ? 'DINE-IN' : 'TAKE-OUT';
    const cardCanvas = document.createElement('canvas');
    cardCanvas.width = 560;
    cardCanvas.height = 760;
    const ctx = cardCanvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cardCanvas.width, cardCanvas.height);

    ctx.fillStyle = '#f97316';
    ctx.fillRect(0, 0, cardCanvas.width, 14);

    ctx.fillStyle = '#18181b';
    ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MR HUNGRY KITCHEN', 280, 62);

    ctx.fillStyle = '#71717a';
    ctx.font = '600 15px system-ui, -apple-system, sans-serif';
    ctx.fillText(`ORDER QR PASS • ${diningLabel}`, 280, 90);

    ctx.fillStyle = '#fff7ed';
    ctx.fillRect(40, 114, 480, 112);
    ctx.strokeStyle = '#fed7aa';
    ctx.lineWidth = 2;
    ctx.strokeRect(40, 114, 480, 112);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#9a3412';
    ctx.font = 'bold 12px system-ui, -apple-system, sans-serif';
    ctx.fillText('ORDER PASS NUMBER', 62, 142);

    ctx.fillStyle = '#18181b';
    ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(pass.passCode, 62, 174);

    ctx.fillStyle = '#52525b';
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Status: ${pass.orderStatus}`, 62, 204);

    ctx.fillStyle = '#18181b';
    ctx.fillRect(396, 130, 106, 78);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fdba74';
    ctx.font = 'bold 11px system-ui, -apple-system, sans-serif';
    ctx.fillText('QUEUE #', 449, 154);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(pass.queueNumber, 449, 188);

    const qrImg = new Image();
    qrImg.onload = () => {
      ctx.drawImage(qrImg, 165, 250, 230, 230);

      ctx.textAlign = 'center';
      ctx.fillStyle = '#18181b';
      ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
      ctx.fillText(`Total: ₱${pass.total} (${pass.paymentMethod.toUpperCase()})`, 280, 518);

      ctx.fillStyle = '#52525b';
      ctx.font = '600 14px system-ui, -apple-system, sans-serif';
      ctx.fillText(`Customer: ${pass.customerName} • ${diningLabel}`, 280, 548);

      if (pass.paymentStatus === 'PAID') {
        ctx.fillStyle = '#15803d';
        ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
        ctx.fillText(`Cooking now • Est. pickup in ~${pass.estimatedPickupMinutes} mins`, 280, 578);
      } else {
        ctx.fillStyle = '#b45309';
        ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
        ctx.fillText('Present at counter to pay & start order', 280, 578);
      }

      ctx.fillStyle = '#71717a';
      ctx.font = '13px system-ui, -apple-system, sans-serif';
      ctx.fillText(pass.createdAt, 280, 610);

      const link = document.createElement('a');
      link.download = `${pass.passCode}.png`;
      link.href = cardCanvas.toDataURL('image/png');
      link.click();
    };
    qrImg.src = pass.qrDataUrl;
  }

  completeOrderAndGoToPasses(): void {
    this.showQrPassModal = false;
    this.router.navigate(['/passes']);
  }

  logout(): void {
    this.showLogoutConfirmModal = true;
    this.cdr.detectChanges();
  }

  cancelLogout(): void {
    this.showLogoutConfirmModal = false;
    this.cdr.detectChanges();
  }

  confirmLogout(): void {
    this.showLogoutConfirmModal = false;

    this.loading = true;
    this.startLoadingMessages();
    this.currentLoadingMessage = 'Logging out of your account...';
    this.cdr.detectChanges();

    localStorage.removeItem('currentUser');
    this.currentUser = null;
    this.isLoggedIn = false;
    this.isAdminUser = false;
    this.isStaffUser = false;
    this.cart = [];
    this.clearStockNotice();
    this.applyRewardToOrder = false;
    this.loyalty = {
      stamps: 0,
      goal: 10,
      lastStampDateKey: null,
      rewardUnlocked: false,
      selectedReward: 'FREE_DRINK',
      stampedDates: []
    };
    this.loyaltyNotice = 'Sign in to earn 1 stamp per order on separate dates.';
    this.showAddModal = false;
    this.showMobileCartModal = false;
    this.showPaymentModal = false;
    this.showSelectionAlertModal = false;
    this.showQrPassModal = false;

    setTimeout(() => {
      this.loading = false;
      this.stopLoadingMessages();
      this.cdr.detectChanges();
    }, 1200);
  }
}