document.addEventListener('DOMContentLoaded', async () => {
  const usernameInput = document.getElementById('username');
  const passwordInput = document.getElementById('password');
  const rememberCheck = document.getElementById('remember-check');
  const driveSelector = document.getElementById('drive-selector');
  const browseImageBtn = document.getElementById('browse-image-btn');
  const imageFileInput = document.getElementById('image-file-input');
  const selectedImagePath = document.getElementById('selected-image-path');
  const flashBtn = document.getElementById('flash-btn');
  const progressContainer = document.getElementById('progress-container');
  const progressBar = document.querySelector('.progress-fill');
  const progressText = document.getElementById('progress-text');

  let selectedImage = null;
  let selectedDrive = null;

  // Load saved settings
  const saved = await window.electronAPI.getSettings();
  if (saved.username) usernameInput.value = saved.username;
  if (saved.password) passwordInput.value = saved.password;
  if (saved.rememberCredentials !== undefined) rememberCheck.checked = saved.rememberCredentials;

  // Load USB drives
  const drives = await window.electronAPI.getUsbDrives();
  if (drives.length > 0) {
    drives.forEach(drive => {
      const option = document.createElement('option');
      option.value = drive.device;
      option.textContent = `${drive.displayName} (${drive.size})`;
      driveSelector.appendChild(option);
    });
    selectedDrive = drives[0].device;
    driveSelector.disabled = false;
  } else {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'No USB drives found';
    option.disabled = true;
    driveSelector.appendChild(option);
    flashBtn.disabled = true;
  }

  // Auto-select the latest built image from output directory
  const outputDir = window.electronAPI.remote ? 'output' : '../output';
  try {
    const images = await window.electronAPI.listOutputImages();
    if (images.length > 0) {
      // Auto-select the first (most recent) image
      const image = images[0];
      selectedImage = image.path;
      selectedImagePath.textContent = `Selected: ${image.name}`;
      selectedImagePath.className = 'hint';
      flashBtn.disabled = false;
      console.log(`Auto-selected image: ${image.name}`);
    }
  } catch (e) {
    console.log('Could not auto-detect images:', e.message);
  }

  // Select image file
  browseImageBtn.addEventListener('click', () => {
    imageFileInput.click();
  });

  imageFileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
      selectedImage = file.path;
      selectedImagePath.textContent = `Selected: ${file.name}`;
      selectedImagePath.className = 'hint';
      flashBtn.disabled = false;
    }
  });

  // Select drive
  driveSelector.addEventListener('change', (e) => {
    selectedDrive = e.target.value;
  });

  // Flash to USB
  flashBtn.addEventListener('click', async () => {
    const username = usernameInput.value.trim();
    const password = passwordInput.value.trim();

    if (!selectedImage) {
      alert('Please select an AI OS image file');
      return;
    }

    if (!selectedDrive) {
      alert('Please select a USB drive');
      return;
    }

    flashBtn.disabled = true;
    progressContainer.style.display = 'block';
    progressBar.style.width = '0%';
    progressText.textContent = '0%';

    try {
      const result = await window.electronAPI.writeImageToUsb({
        imagePath: selectedImage,
        device: selectedDrive,
        username,
        password
      });

      if (result.success) {
        progressText.textContent = 'Complete!';
        setTimeout(() => {
          progressContainer.style.display = 'none';
          flashBtn.disabled = false;
          alert('AI OS Kernel successfully flashed to USB!');
        }, 1500);
      } else {
        progressText.textContent = 'Failed!';
        setTimeout(() => {
          progressContainer.style.display = 'none';
          flashBtn.disabled = false;
          alert(`Failed to flash USB: ${result.error}`);
        }, 1500);
      }
    } catch (err) {
      progressText.textContent = 'Error!';
      setTimeout(() => {
        progressContainer.style.display = 'none';
        flashBtn.disabled = false;
        alert(`Error: ${err.message}`);
      }, 1500);
    }
  });
});