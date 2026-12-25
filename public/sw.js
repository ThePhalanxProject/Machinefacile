self.addEventListener("push", (event) => {
  const data = event.data?.json()?.data;
  if (data?.body)
    event.waitUntil(
      self.registration.showNotification("Machines faciles", {
        body: data.body,
        tag: data.tag,
        icon: "/icons/icon-192.png",
      }),
    );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/"));
});
