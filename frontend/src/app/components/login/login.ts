import { Component, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../services/api.service';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [CommonModule, RouterLink, FormsModule],
  templateUrl: './login.html',
  styleUrl: './login.css'
})
export class Login implements OnInit, OnDestroy {
  isLoading = false;
  usernameInput = '';
  emailInput = '';
  passwordInput = '';
  agreeTerms = false;

  showAccountAlert = false;
  accountAlertMessage = '';

  showChangePasswordModal = false;
  cpEmailInput = '';
  cpCurrentPasswordInput = '';
  cpNewPasswordInput = '';
  cpConfirmPasswordInput = '';
  cpErrorMessage = '';
  cpSuccessMessage = '';
  isChangingPassword = false;

  loadingMessages: string[] = [
    'Connecting to authentication server...',
    'Verifying credentials & security tokens...',
    'Preparing your portal workspace...'
  ];
  currentLoadingMessage: string = this.loadingMessages[0];
  private messageInterval: any;

  private authenticatedUser: any = null;

  constructor(
    private router: Router,
    private apiService: ApiService,
    private cdr: ChangeDetectorRef
  ) {}

  ngOnInit(): void {
    this.isLoading = true;
    this.startLoadingMessages();

    setTimeout(() => {
      this.isLoading = false;
      this.stopLoadingMessages();
      this.cdr.detectChanges();
    }, 3600);
  }

  ngOnDestroy(): void {
    this.stopLoadingMessages();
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

  private maskEmail(raw: string): string {
    const val = String(raw || '').trim();
    const atIndex = val.indexOf('@');
    if (atIndex === -1) return val;
    const local = val.slice(0, atIndex);
    const domain = val.slice(atIndex);
    return `${local.slice(0, Math.min(2, local.length))}****${domain}`;
  }

  onLogin(): void {
    if (!this.usernameInput.trim()) {
      this.accountAlertMessage = 'Please enter your username.';
      this.showAccountAlert = true;
      return;
    }

    if (!this.emailInput.trim()) {
      this.accountAlertMessage = 'Please enter your email address.';
      this.showAccountAlert = true;
      return;
    }

    if (!this.passwordInput.trim()) {
      this.accountAlertMessage = 'Please enter your password.';
      this.showAccountAlert = true;
      return;
    }

    if (!this.agreeTerms) {
      this.accountAlertMessage = 'Please agree to the terms regarding email identification usage.';
      this.showAccountAlert = true;
      return;
    }

    this.isLoading = true;
    this.startLoadingMessages();

    const cleanEmail = this.emailInput.toLowerCase().trim();
    const cleanUsername = this.usernameInput.trim();

    this.apiService.loginUser({
      username: cleanUsername,
      email: cleanEmail,
      password: this.passwordInput
    }).subscribe({
      next: (response) => {
        if (response?.success && response?.user) {
          this.authenticatedUser = response.user;

          localStorage.setItem('currentUser', JSON.stringify({
            id: this.authenticatedUser.id,
            name: this.authenticatedUser.name,
            email: this.authenticatedUser.email,
            role: this.authenticatedUser.role
          }));

          const role = this.authenticatedUser.role ? this.authenticatedUser.role.toLowerCase().trim() : '';

          // Record new customer account creation in D1 Activity Log
          if (role === 'customer' && String(response.message || '').toLowerCase().includes('created')) {
            this.apiService
              .addActivityLog({
                category: 'new_customer',
                actor: this.authenticatedUser.name || cleanUsername,
                role: 'CUSTOMER',
                action: 'New Customer Account',
                email: this.maskEmail(cleanEmail),
                details: `Created a new customer account (${this.authenticatedUser.name || cleanUsername})`
              })
              .subscribe({ error: () => {} });
          }

          setTimeout(() => {
            this.isLoading = false;
            this.stopLoadingMessages();
            this.cdr.detectChanges();

            if (role === 'admin') {
              this.router.navigate(['/admin-dashboard']);
            } else if (role === 'staff') {
              this.router.navigate(['/kiosk']);
            } else {
              this.router.navigate(['/menu']);
            }
          }, 1000);
        } else {
          this.isLoading = false;
          this.stopLoadingMessages();
          this.accountAlertMessage = response?.message || 'Unable to sign in.';
          this.showAccountAlert = true;
          this.cdr.detectChanges();
        }
      },
      error: (err) => {
        this.isLoading = false;
        this.stopLoadingMessages();

        // Record silent security tracking event in D1 Activity Log
        this.apiService
          .addActivityLog({
            category: 'security_silent',
            actor: cleanUsername || 'Unknown',
            role: 'SECURITY',
            action: 'Failed Sign-In Attempt',
            email: this.maskEmail(cleanEmail),
            details: err.error?.message || 'Failed authentication attempt'
          })
          .subscribe({ error: () => {} });

        this.accountAlertMessage = err.error?.message || 'Invalid credentials or server connection failed.';
        this.showAccountAlert = true;
        this.cdr.detectChanges();
      }
    });
  }

  openChangePasswordModal(): void {
    this.cpEmailInput = this.emailInput.trim();
    this.cpCurrentPasswordInput = '';
    this.cpNewPasswordInput = '';
    this.cpConfirmPasswordInput = '';
    this.cpErrorMessage = '';
    this.cpSuccessMessage = '';
    this.isChangingPassword = false;
    this.showChangePasswordModal = true;
  }

  closeChangePasswordModal(): void {
    if (this.isChangingPassword) return;
    this.showChangePasswordModal = false;
    this.cpErrorMessage = '';
    this.cpSuccessMessage = '';
  }

  onChangePassword(): void {
    this.cpErrorMessage = '';
    this.cpSuccessMessage = '';

    const email = this.cpEmailInput.toLowerCase().trim();
    const currentPassword = this.cpCurrentPasswordInput;
    const newPassword = this.cpNewPasswordInput;
    const confirmPassword = this.cpConfirmPasswordInput;

    if (!email) {
      this.cpErrorMessage = 'Please enter your account email address.';
      return;
    }

    if (!currentPassword.trim()) {
      this.cpErrorMessage = 'Please enter your current password.';
      return;
    }

    if (!newPassword.trim()) {
      this.cpErrorMessage = 'Please enter a new password.';
      return;
    }

    if (newPassword.length < 6) {
      this.cpErrorMessage = 'New password must be at least 6 characters.';
      return;
    }

    if (newPassword === currentPassword) {
      this.cpErrorMessage = 'New password must be different from your current password.';
      return;
    }

    if (newPassword !== confirmPassword) {
      this.cpErrorMessage = 'New password and confirmation do not match.';
      return;
    }

    const api = this.apiService as any;
    const request$ =
      typeof api.changePassword === 'function'
        ? api.changePassword({ email, currentPassword, newPassword })
        : typeof api.updatePassword === 'function'
          ? api.updatePassword({ email, currentPassword, newPassword })
          : null;

    if (!request$) {
      this.cpErrorMessage = 'Change password service method is not configured yet in ApiService.';
      return;
    }

    this.isChangingPassword = true;

    request$.subscribe({
      next: (res: any) => {
        this.isChangingPassword = false;
        if (res && res.success === false) {
          this.cpErrorMessage = res.message || 'Unable to update password.';
        } else {
          this.cpSuccessMessage = res?.message || 'Password updated successfully. You can now sign in.';

          this.apiService
            .addActivityLog({
              category: 'security_silent',
              actor: email.split('@')[0] || 'User',
              role: 'SECURITY',
              action: 'Password Changed',
              email: this.maskEmail(email),
              details: 'Account password updated via self-service reset'
            })
            .subscribe({ error: () => {} });

          this.emailInput = email;
          this.passwordInput = '';
          this.cpCurrentPasswordInput = '';
          this.cpNewPasswordInput = '';
          this.cpConfirmPasswordInput = '';
        }
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.isChangingPassword = false;
        this.cpErrorMessage = err.error?.message || 'Failed to change password. Check your current password.';
        this.cdr.detectChanges();
      }
    });
  }

  closeModal(): void {
    this.showAccountAlert = false;
  }
}