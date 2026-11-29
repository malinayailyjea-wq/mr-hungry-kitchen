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

  // Modal states
  showAccountAlert = false;
  accountAlertMessage = '';

  // Change Password modal & form state
  showChangePasswordModal = false;
  cpEmailInput = '';
  cpCurrentPasswordInput = '';
  cpNewPasswordInput = '';
  cpConfirmPasswordInput = '';
  cpErrorMessage = '';
  cpSuccessMessage = '';
  isChangingPassword = false;

  // Rotating loading messages
  loadingMessages: string[] = [
    'Connecting to MySQL authentication server...',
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

  // 1. Trigger the loading screen automatically when opening the login page
  ngOnInit(): void {
    this.isLoading = true;
    this.startLoadingMessages();

    // Keep the loading overlay active for 3.6 seconds on initial entry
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

  onLogin(): void {
    console.log('Login / Sign Up button clicked!');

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

    // Play loading screen again when submitting credentials
    this.isLoading = true;
    this.startLoadingMessages();

    // Call backend API to verify or auto-register against MySQL database
    this.apiService.loginUser({
      username: this.usernameInput.trim(),
      email: this.emailInput.toLowerCase().trim(),
      password: this.passwordInput
    }).subscribe({
      next: (response) => {
        console.log('Server response received:', response);

        if (response.success) {
          this.authenticatedUser = response.user;

          localStorage.setItem('currentUser', JSON.stringify({
            name: this.authenticatedUser.name,
            email: this.authenticatedUser.email,
            role: this.authenticatedUser.role
          }));

          const role = this.authenticatedUser.role ? this.authenticatedUser.role.toLowerCase().trim() : '';

          // Enforce 3.6-second loading duration before navigating away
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
        }
      },
      error: (err) => {
        this.isLoading = false;
        this.stopLoadingMessages();
        console.error('Login error details:', err);
        this.accountAlertMessage = err.error?.message || 'Invalid credentials or database connection failed.';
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
        console.error('Change password error:', err);
        this.cpErrorMessage = err.error?.message || 'Failed to change password. Check your current password.';
        this.cdr.detectChanges();
      }
    });
  }

  closeModal(): void {
    this.showAccountAlert = false;
  }
}