import { Routes } from '@angular/router';
import { Login } from './components/login/login';
import { CustomerMenu } from './components/customer-menu/customer-menu';
import { AdminDashboard } from './components/admin-dashboard/admin-dashboard';
import { KioskScanner } from './components/kiosk-scanner/kiosk-scanner';
import { MyPasses } from './components/my-passes/my-passes';

export const routes: Routes = [
  { path: '', redirectTo: 'menu', pathMatch: 'full' }, // Guests land on menu by default
  { path: 'login', component: Login },
  { path: 'menu', component: CustomerMenu },
  { path: 'passes', component: MyPasses },
  { path: 'admin-dashboard', component: AdminDashboard },
  { path: 'kiosk', component: KioskScanner },
  { path: '**', redirectTo: 'menu' } // Fallback to menu instead of login for guests
];