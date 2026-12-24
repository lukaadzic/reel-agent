const button = document.getElementById('copy');
button.addEventListener('click', async () => {
  const command = document.getElementById('command');
  try {
    await navigator.clipboard.writeText(command.textContent);
    button.textContent = 'Copied';
  } catch {
    getSelection().selectAllChildren(command);
    button.textContent = 'Press Cmd+C';
  }
  setTimeout(() => { button.textContent = 'Copy'; }, 2000);
});
