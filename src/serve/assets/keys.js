(function () {
  'use strict';

  function actionForEnter(isCoarsePointer, event) {
    if (!event || event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return 'none';
    if (isCoarsePointer) return (event.metaKey || event.ctrlKey) ? 'send' : 'newline';
    return event.shiftKey ? 'newline' : 'send';
  }

  window.KeyhushKeys = { actionForEnter: actionForEnter };
})();
