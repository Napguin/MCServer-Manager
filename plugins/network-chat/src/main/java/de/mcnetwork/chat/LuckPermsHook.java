package de.mcnetwork.chat;

import net.luckperms.api.LuckPerms;
import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.cacheddata.CachedMetaData;
import net.luckperms.api.event.user.UserDataRecalculateEvent;
import net.luckperms.api.model.group.Group;
import net.luckperms.api.model.user.User;
import net.luckperms.api.node.NodeType;
import net.luckperms.api.node.types.InheritanceNode;
import net.luckperms.api.node.types.MetaNode;
import net.luckperms.api.query.QueryOptions;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

/**
 * Alles, was LuckPerms braucht. Eigene Klasse, damit die LuckPerms-Klassen
 * nur geladen werden, wenn LuckPerms installiert ist.
 */
final class LuckPermsHook {

    record Rank(String name, String displayName, int weight) {
    }

    private LuckPermsHook() {
    }

    private static LuckPerms api() {
        return LuckPermsProvider.get();
    }

    private static CachedMetaData meta(Player player) {
        return api().getPlayerAdapter(Player.class).getMetaData(player);
    }

    static String prefix(Player player) {
        String value = meta(player).getPrefix();
        return value == null ? "" : value;
    }

    static String suffix(Player player) {
        String value = meta(player).getSuffix();
        return value == null ? "" : value;
    }

    static int weight(Player player) {
        String primary = meta(player).getPrimaryGroup();
        Group group = primary == null ? null : api().getGroupManager().getGroup(primary);
        return group == null ? 0 : group.getWeight().orElse(0);
    }

    static boolean vanished(Player player) {
        return "true".equals(meta(player).getMetaValue("vanished"));
    }

    /** Recht eines Spielers, der noch nicht online ist. Blockiert – nur asynchron aufrufen. */
    static boolean hasPermission(UUID uuid, String permission) {
        return api().getUserManager().loadUser(uuid).join().getCachedData().getPermissionData()
                .checkPermission(permission).asBoolean();
    }

    static void onRecalculate(Plugin plugin, Consumer<UUID> listener) {
        api().getEventBus().subscribe(plugin, UserDataRecalculateEvent.class, e -> listener.accept(e.getUser().getUniqueId()));
    }

    /** Vanish als LuckPerms-Meta speichern; LuckPerms verteilt das an alle Server. */
    static CompletableFuture<Void> setVanished(UUID uuid, boolean vanished) {
        return api().getUserManager().modifyUser(uuid, user -> {
            user.data().clear(NodeType.META.predicate(node -> node.getMetaKey().equals("vanished")));
            if (vanished) user.data().add(MetaNode.builder("vanished", "true").build());
        }).thenCompose(v -> pushUpdate(uuid));
    }

    static List<Rank> ranks() {
        return api().getGroupManager().getLoadedGroups().stream()
                .map(g -> new Rank(g.getName(), g.getDisplayName() != null ? g.getDisplayName() : g.getName(), g.getWeight().orElse(0)))
                .sorted(Comparator.comparingInt(Rank::weight).reversed())
                .toList();
    }

    // ---------- Rangschutz ----------

    /** Wer eins dieser Rechte hat, gehört zum Team und ist vor gleich- oder niedrigerrangigen geschützt. */
    private static final List<String> TEAM = List.of("network.admin", "network.kick", "network.mute", "network.tempban",
            "network.ban", "network.rank", "network.servers", "network.gamemode", "network.inventory", "lobby.admin", "luckperms.editor");

    /** Rang eines Spielers: Gewicht seiner höchsten Rolle, alle Rechte (*), Mitglied des Teams. */
    record Standing(int weight, boolean all, boolean team) {

        /** Darf jemand mit diesem Rang gegen den anderen vorgehen? Mit allen Rechten auch bei gleichem Rang. */
        boolean mayActOn(Standing other) {
            return !other.team || (all ? weight >= other.weight : weight > other.weight);
        }

        /** Darf diese Rolle vergeben werden? Rollen ohne Gewicht, die Team-Rechte haben, sind nicht einzuordnen. */
        boolean mayAssign(Rank rank, boolean teamRank) {
            if (all) return rank.weight() <= weight;
            return rank.weight() < weight && (rank.weight() > 0 || !teamRank);
        }
    }

    /**
     * Nur echte LuckPerms-Einträge zählen, der OP-Status eines einzelnen Servers nicht.
     * Beim Ziel gelten auch Rechte, die es nur auf einem anderen Server hat.
     */
    private static Standing standing(User user, QueryOptions options) {
        int weight = user.getInheritedGroups(options).stream().mapToInt(g -> g.getWeight().orElse(0)).max().orElse(0);
        var permissions = user.getCachedData().getPermissionData(options);
        boolean all = permissions.checkPermission("*").asBoolean();
        return new Standing(weight, all, all || TEAM.stream().anyMatch(p -> permissions.checkPermission(p).asBoolean()));
    }

    static CompletableFuture<Standing> actor(UUID uuid) {
        return api().getUserManager().loadUser(uuid)
                .thenApply(user -> standing(user, api().getContextManager().getStaticQueryOptions()));
    }

    static CompletableFuture<Standing> target(UUID uuid) {
        return api().getUserManager().loadUser(uuid).thenApply(user -> standing(user, QueryOptions.nonContextual()));
    }

    /** Darf der Spieler gegen das Ziel vorgehen (Kick, Mute, Bann, Rang, Inventar, Spielmodus)? */
    static CompletableFuture<Boolean> mayActOn(UUID actor, UUID target) {
        return actor(actor).thenCombine(target(target), Standing::mayActOn);
    }

    static boolean mayAssign(Standing actor, Rank rank) {
        Group group = api().getGroupManager().getGroup(rank.name());
        if (group == null) return false;
        var permissions = group.getCachedData().getPermissionData(QueryOptions.nonContextual());
        return actor.mayAssign(rank, TEAM.stream().anyMatch(p -> permissions.checkPermission(p).asBoolean()));
    }

    /** Ersetzt alle Rollen des Spielers durch genau diese eine. */
    static CompletableFuture<Void> setRank(UUID uuid, String group) {
        return api().getUserManager().modifyUser(uuid, user -> {
            user.data().clear(NodeType.INHERITANCE::matches);
            user.data().add(InheritanceNode.builder(group).build());
        }).thenCompose(v -> pushUpdate(uuid));
    }

    private static CompletableFuture<Void> pushUpdate(UUID uuid) {
        return api().getUserManager().loadUser(uuid).thenAccept((User user) ->
                api().getMessagingService().ifPresent(service -> service.pushUserUpdate(user)));
    }
}
