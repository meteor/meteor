// Cordova Google Sign-In uses a native SDK rather than an OAuth browser popup.
exports.login = function (options, success, failure) {
  if (options.webClientId !== 'fake-google-client') return failure('Unexpected client');
  const prompt = document.createElement('div');
  for (const label of ['Approve', 'Deny']) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = () => {
      prompt.remove();
      if (label === 'Approve') success({ accessToken: 'google-access' });
      else failure('Cancelled');
    };
    prompt.appendChild(button);
  }
  document.getElementById('native-oauth').prepend(prompt);
};
exports.logout = function (success) { success(); };
