package de.mcnetwork.chat;

import com.destroystokyo.paper.event.server.PaperServerListPingEvent;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import de.mcnetwork.chat.NetworkClient.Ban;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.AsyncPlayerPreLoginEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.util.CachedServerIcon;

import javax.imageio.ImageIO;
import java.io.ByteArrayInputStream;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Einzelserver ohne Proxy: übernimmt, was im Netzwerk das Velocity-Plugin macht –
 * Status und Spieler ans Dashboard melden, Kicks und Banns, MOTD mit Icon,
 * Wartungsmodus sowie Kopf- und Fußzeile der Tab-Liste.
 */
final class StandaloneMode implements Listener {

    private static final MiniMessage MM = MiniMessage.miniMessage();
    private static final LegacyComponentSerializer SECTION = LegacyComponentSerializer.legacySection();
    private static final UUID SAMPLE_ID = new UUID(0, 0);

    private final NetworkChat plugin;
    private final NetworkClient client;
    private volatile JsonObject motd;
    private volatile CachedServerIcon icon;
    private volatile String motdVersion = "";
    private int defaultMaxPlayers;
    private boolean warned;

    StandaloneMode(NetworkChat plugin) {
        this.plugin = plugin;
        this.client = plugin.client();
    }

    void enable() {
        defaultMaxPlayers = plugin.getServer().getMaxPlayers();
        plugin.getServer().getPluginManager().registerEvents(this, plugin);
        plugin.getServer().getAsyncScheduler().runAtFixedRate(plugin, task -> sync(), 2, 3, TimeUnit.SECONDS);
        plugin.getServer().getAsyncScheduler().runAtFixedRate(plugin, task -> updateTab(), 3, 2, TimeUnit.SECONDS);
        plugin.getServer().getCommandMap().register("network", new SpawnCommand());
        plugin.getLogger().info("Einzelserver-Modus: Banns, MOTD und Status laufen ohne Proxy.");
    }

    /** /spawn zum Weltspawn. Im Netzwerk gibt es dafür die Lobby, dort bleibt der Befehl frei. */
    private final class SpawnCommand extends Command {
        SpawnCommand() {
            super("spawn", "Zurück zum Spawn.", "/spawn", List.of());
            setPermission("network.spawn");
        }

        @Override
        public boolean execute(CommandSender sender, String label, String[] args) {
            if (!testPermission(sender) || !(sender instanceof Player player)) return true;
            Location spawn = plugin.getServer().getWorlds().get(0).getSpawnLocation().toCenterLocation();
            spawn.setY(spawn.getBlockY());
            player.teleportAsync(spawn, PlayerTeleportEvent.TeleportCause.COMMAND);
            return true;
        }
    }

    private List<? extends Player> visiblePlayers() {
        return plugin.getServer().getOnlinePlayers().stream().filter(p -> !plugin.isVanished(p)).toList();
    }

    // ---------- Abgleich mit dem Dashboard ----------

    private void sync() {
        try {
            JsonObject answer = client.reportStatus(status());
            if (answer.has("kicks")) {
                for (JsonElement e : answer.getAsJsonArray("kicks")) kick(e.getAsJsonObject());
            }
            String wanted = client.motdVersion();
            if (!wanted.isEmpty() && !wanted.equals(motdVersion)) updateMotd(client.fetchMotd());
            warned = false;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            if (!warned) plugin.getLogger().warning("Status konnte nicht gemeldet werden: " + e.getMessage());
            warned = true;
        }
    }

    private JsonObject status() {
        JsonArray players = new JsonArray();
        int visible = 0;
        for (Player player : plugin.getServer().getOnlinePlayers()) {
            boolean vanished = plugin.isVanished(player);
            JsonObject p = new JsonObject();
            p.addProperty("uuid", player.getUniqueId().toString());
            p.addProperty("name", player.getName());
            p.addProperty("server", client.serverId());
            p.addProperty("vanished", vanished);
            p.addProperty("ping", player.getPing());
            players.add(p);
            if (!vanished) visible++;
        }
        JsonObject self = new JsonObject();
        self.addProperty("online", true);
        self.addProperty("players", visible);
        JsonObject servers = new JsonObject();
        servers.add(client.serverId(), self);
        JsonObject body = new JsonObject();
        body.add("servers", servers);
        body.add("players", players);
        body.addProperty("totalPlayers", visible);
        return body;
    }

    /** Kicks aus Dashboard, Admin-Menü und nach einem Bann. */
    private void kick(JsonObject kick) {
        Player player = plugin.getServer().getPlayer(UUID.fromString(kick.get("uuid").getAsString()));
        if (player == null) return;
        String reason = Lang.german(player.locale()) || !kick.has("reason_en")
                ? kick.get("reason").getAsString() : kick.get("reason_en").getAsString();
        player.getScheduler().run(plugin, task -> player.kick(Component.text(reason)), null);
    }

    private void updateMotd(JsonObject settings) {
        CachedServerIcon newIcon = null;
        String data = NetworkClient.str(settings, "icon", "");
        if (!data.isBlank()) {
            try {
                byte[] png = Base64.getDecoder().decode(data.substring(data.indexOf(',') + 1));
                newIcon = Bukkit.loadServerIcon(ImageIO.read(new ByteArrayInputStream(png)));
            } catch (Exception e) {
                plugin.getLogger().warning("Server-Icon ist ungültig: " + e.getMessage());
            }
        }
        icon = newIcon;
        motd = settings;
        motdVersion = NetworkClient.str(settings, "version", "");
        // Anders als am Proxy ist das hier auch die echte Grenze
        int max = settings.has("maxPlayers") ? settings.get("maxPlayers").getAsInt() : 0;
        plugin.getServer().getGlobalRegionScheduler().run(plugin,
                task -> plugin.getServer().setMaxPlayers(max > 0 ? max : defaultMaxPlayers));
        plugin.getLogger().info("MOTD aktualisiert" + (client.maintenance() ? " (Wartungsmodus aktiv)" : ""));
    }

    // ---------- Banns und Wartungsmodus ----------

    @EventHandler(priority = EventPriority.HIGH)
    public void onPreLogin(AsyncPlayerPreLoginEvent event) {
        if (event.getLoginResult() != AsyncPlayerPreLoginEvent.Result.ALLOWED) return;
        // Direkt nach dem Start sind die Banns evtl. noch nicht da: dann hier darauf warten
        if (!client.loaded()) client.refresh();
        Ban ban = client.ban(event.getUniqueId());
        if (ban != null) {
            // Die Sprache des Spielers ist hier noch nicht bekannt
            event.disallow(AsyncPlayerPreLoginEvent.Result.KICK_BANNED, Component.text(ban.message() + "\n\n" + ban.messageEn()));
            return;
        }
        if (client.maintenance() && !plugin.hasPermission(event.getUniqueId(), "network.maintenance.bypass")) {
            JsonObject s = motd;
            String text = s == null ? "" : NetworkClient.str(s, "maintenanceKick", "");
            event.disallow(AsyncPlayerPreLoginEvent.Result.KICK_OTHER,
                    Component.text(text.isBlank() ? "Wartungsarbeiten / Maintenance" : text));
        }
    }

    // ---------- Serverliste ----------

    @EventHandler
    public void onPing(PaperServerListPingEvent event) {
        JsonObject s = motd;
        if (s == null) return;
        var network = Placeholder.parsed("network", client.networkName());
        boolean maintenance = client.maintenance();

        String line1 = NetworkClient.str(s, "line1", "");
        String line2 = NetworkClient.str(s, maintenance ? "maintenanceLine2" : "line2", "");
        if (!line1.isBlank() || !line2.isBlank()) {
            event.motd(MM.deserialize(line1, network).append(Component.newline()).append(MM.deserialize(line2, network)));
        }
        if (icon != null) event.setServerIcon(icon);

        List<? extends Player> visible = visiblePlayers();
        event.setNumPlayers(visible.size()); // Unsichtbare nicht mitzählen
        event.getListedPlayers().clear();
        String hover = NetworkClient.str(s, "hover", "");
        if (!hover.isBlank()) {
            for (String line : hover.split("\n")) {
                event.getListedPlayers().add(new PaperServerListPingEvent.ListedPlayerInfo(
                        SECTION.serialize(MM.deserialize(line, network)), SAMPLE_ID));
            }
        } else {
            visible.stream().limit(12).forEach(p ->
                    event.getListedPlayers().add(new PaperServerListPingEvent.ListedPlayerInfo(p.getName(), p.getUniqueId())));
            if (visible.size() > 12) {
                event.getListedPlayers().add(new PaperServerListPingEvent.ListedPlayerInfo("§7… +" + (visible.size() - 12), SAMPLE_ID));
            }
        }
        // Wartung: statt der Ping-Balken steht rot "Wartung" in der Serverliste
        if (maintenance) {
            event.setProtocolVersion(-1);
            event.setVersion("Wartung / Maintenance");
        }
    }

    // ---------- Tab-Liste ----------

    private void updateTab() {
        int online = visiblePlayers().size();
        for (Player player : plugin.getServer().getOnlinePlayers()) {
            boolean german = Lang.german(player.locale());
            TagResolver resolver = TagResolver.resolver(
                    Placeholder.parsed("network", client.networkName()),
                    Placeholder.unparsed("player", player.getName()),
                    Placeholder.unparsed("server", client.networkName()),
                    Placeholder.unparsed("online", String.valueOf(online)),
                    Placeholder.unparsed("server_online", String.valueOf(online)),
                    Placeholder.unparsed("ping", String.valueOf(player.getPing())),
                    Placeholder.unparsed("servers_list", ""));
            player.sendPlayerListHeaderAndFooter(
                    MM.deserialize(client.text("tabHeader", german), resolver),
                    MM.deserialize(client.text("tabFooter", german), resolver));
        }
    }
}
